"""
무료 OCR 서버 (내 PC에서만 실행, 인터넷으로 사진을 보내지 않음)
- EasyOCR로 사진 속 중국어(간체, 확신도가 낮으면 번체로 한 번 더)·영어·숫자를 읽어 줄 단위로 돌려준다.
- 번역은 하지 않는다. 번역은 확장 프로그램이 크롬 내장 번역으로 한다.

실행: OCR서버_켜기.bat 더블클릭
주소: http://127.0.0.1:8765  (내 PC 안에서만 접속 가능)
"""
import base64
import binascii
import io
import os
import threading
import time

import numpy as np
import uvicorn
from fastapi import FastAPI, HTTPException
from PIL import Image, ImageOps
from pydantic import BaseModel

PORT = int(os.environ.get('OCR_PORT', '8765'))
# 작은 글자는 잘못 읽기 쉬워서 최대 2배로 키운다. 단, 긴 변은 OCR_MAX_SIDE를 넘지 않게 한다.
OCR_SCALE = float(os.environ.get('OCR_SCALE', '2'))
OCR_MAX_SIDE = int(os.environ.get('OCR_MAX_SIDE', '2400'))
MIN_CONFIDENCE = 0.1  # 이보다 확신이 낮은 조각은 버린다 (잡음)
# 처음에 못 읽었을 때 다시 시도: 짧은 변이 이 값보다 작으면 더 키운다 (최대 RETRY_MAX_SCALE배)
RETRY_MIN_SIDE = int(os.environ.get('OCR_RETRY_MIN_SIDE', '240'))
RETRY_MAX_SCALE = float(os.environ.get('OCR_RETRY_MAX_SCALE', '4'))
# 간체로 읽은 결과의 평균 확신도가 이보다 낮으면 번체 모델로 한 번 더 읽어 더 확실한 쪽을 쓴다
TRA_RETRY_CONF = float(os.environ.get('OCR_TRA_RETRY_CONF', '0.5'))
MAX_IMAGE_BYTES = 20 * 1024 * 1024

app = FastAPI(title='중국 상품 OCR 서버')
_lock = threading.Lock()  # EasyOCR은 한 번에 하나씩 처리
_reader = None      # 간체(ch_sim) + 영어
_reader_tra = None  # 번체(ch_tra) + 영어 — EasyOCR은 간체·번체를 한 리더에 같이 못 넣는다
_device = 'cpu'


def load_reader():
    global _reader, _reader_tra, _device
    import torch
    import easyocr
    _device = 'cuda' if torch.cuda.is_available() else 'cpu'
    print('OCR 준비 중... 처음 한 번은 중국어 인식 모델을 내려받아 1~2분 걸립니다.')
    # EasyOCR에서 중국어 간체(ch_sim)는 영어(en)와만 함께 쓸 수 있다.
    _reader = easyocr.Reader(['ch_sim', 'en'], gpu=_device == 'cuda', verbose=False)
    print('번체 모델 준비 중... 처음 한 번은 번체 인식 모델을 내려받습니다.')
    try:
        _reader_tra = easyocr.Reader(['ch_tra', 'en'], gpu=_device == 'cuda', verbose=False)
    except Exception as e:  # 번체를 못 불러와도 간체로는 계속 동작한다
        print(f'번체 모델을 불러오지 못해 간체로만 읽습니다: {e}')
        _reader_tra = None
    print(f'OCR 준비 완료 ({_device}, 간체{" + 번체" if _reader_tra else ""})')


def group_rows(results):
    """EasyOCR 조각들을 같은 줄끼리 묶고, 줄 안에서는 왼쪽부터 이어 붙인다.
    (예: '到手价' 와 '¥168' 이 따로 읽혀도 한 줄 '到手价 ¥168' 이 되어 가격 이름을 붙이기 쉽다)"""
    items = []
    for box, text, conf in results:
        text = (text or '').strip()
        if not text or conf < MIN_CONFIDENCE:
            continue
        xs = [p[0] for p in box]
        ys = [p[1] for p in box]
        y0, y1 = min(ys), max(ys)
        items.append({'x0': min(xs), 'y0': y0, 'y1': y1, 'cy': (y0 + y1) / 2, 'h': max(y1 - y0, 1), 'text': text})

    items.sort(key=lambda it: it['cy'])
    rows = []
    for it in items:
        row = rows[-1] if rows else None
        # 세로 중심 차이가 글자 높이의 절반보다 작으면 같은 줄로 본다
        if row and abs(it['cy'] - row['cy']) < 0.5 * min(it['h'], row['h']):
            row['items'].append(it)
            n = len(row['items'])
            row['cy'] = (row['cy'] * (n - 1) + it['cy']) / n
            row['h'] = max(row['h'], it['h'])
        else:
            rows.append({'cy': it['cy'], 'h': it['h'], 'items': [it]})

    lines = []
    for row in rows:
        row['items'].sort(key=lambda it: it['x0'])
        lines.append(' '.join(it['text'] for it in row['items']))
    return lines


def _resize(img, scale):
    scale = min(scale, OCR_MAX_SIDE / max(img.width, img.height))
    if scale > 1.05:
        img = img.resize((round(img.width * scale), round(img.height * scale)), Image.LANCZOS)
    return img


def _pad(img, px=24):
    """가장자리에 붙은 글자도 찾도록 여백을 둔다 (흰 바탕 기준, 회색조 이미지)"""
    out = Image.new(img.mode, (img.width + 2 * px, img.height + 2 * px), 255)
    out.paste(img, (px, px))
    return out


def _to_bgr(img):
    img = img.convert('RGB')
    return np.array(img)[:, :, ::-1]  # RGB -> BGR (OpenCV 순서)


def ocr_variants(img):
    """처음 방법으로 한 줄도 못 읽었을 때 차례로 다시 시도할 이미지들.
    (흰 글자에 검은 테두리를 두른 장식 글씨, 작은 배너, 가장자리에 붙은 글자 대비)
    (이름, 이미지, readtext 추가 설정) 순서로 돌려준다."""
    gray = ImageOps.autocontrast(img.convert('L'), cutoff=1)
    # 짧은 변이 RETRY_MIN_SIDE보다 작으면 그만큼 더 키운다 (최대 RETRY_MAX_SCALE배)
    big = max(OCR_SCALE, min(RETRY_MAX_SCALE, RETRY_MIN_SIDE / max(1, min(img.width, img.height))))
    gray_big = _resize(gray, big)
    yield '대비 강화', _pad(gray_big), {}
    yield '색 반전', _pad(ImageOps.invert(gray_big)), {}
    yield '민감하게', _pad(gray_big), {'text_threshold': 0.5, 'low_text': 0.3}


def _read(reader, arr, **opts):
    """(줄 목록, 남긴 조각들의 평균 확신도)"""
    results = reader.readtext(arr, detail=1, **opts)
    kept = [conf for _, text, conf in results if (text or '').strip() and conf >= MIN_CONFIDENCE]
    return group_rows(results), (sum(kept) / len(kept) if kept else 0.0)


def read_with(reader, img):
    """한 리더로 읽는다. 한 줄도 못 읽으면 보정한 이미지로 다시 시도한다 (못 찾을 때만 하므로 평소 속도는 그대로).
    (줄 목록, 평균 확신도, 다시 읽은 방식 이름 또는 None)"""
    lines, conf = _read(reader, _to_bgr(_resize(img, OCR_SCALE)))
    if lines:
        return lines, conf, None
    for name, variant, opts in ocr_variants(img):
        lines, conf = _read(reader, _to_bgr(variant), **opts)
        if lines:
            return lines, conf, name
    return [], 0.0, None


def read_lines(img):
    """간체로 먼저 읽고, 못 읽었거나 확신도가 낮으면 번체로 한 번 더 읽어 확신도가 높은 쪽을 쓴다.
    (줄 목록, 'sim' 또는 'tra')"""
    img = img.convert('RGB')
    lines, conf, how = read_with(_reader, img)
    if how:
        print(f'  처음엔 글자를 못 찾아 "{how}" 방식으로 다시 읽음')
    script = 'sim'
    if _reader_tra is not None and (not lines or conf < TRA_RETRY_CONF):
        t_lines, t_conf, t_how = read_with(_reader_tra, img)
        pick = bool(t_lines) and t_conf > conf
        print(f'  간체 확신도 {conf:.2f} → 번체로 다시 읽음: 확신도 {t_conf:.2f} → {"번체" if pick else "간체"} 결과 사용')
        if pick:
            lines, script = t_lines, 'tra'
    return lines, script


class OcrReq(BaseModel):
    image: str  # base64 PNG ("data:" 접두어 없음)


@app.get('/health')
def health():
    langs = ['ch_sim', 'en'] + (['ch_tra'] if _reader_tra is not None else [])
    return {'ok': True, 'ocr': _reader is not None, 'langs': langs, 'device': _device}


@app.post('/ocr')
def ocr(req: OcrReq):
    try:
        raw = base64.b64decode(req.image, validate=True)
    except (binascii.Error, ValueError):
        raise HTTPException(400, 'base64 형식이 아닙니다')
    if len(raw) > MAX_IMAGE_BYTES:
        raise HTTPException(413, '이미지가 너무 큽니다')
    try:
        img = Image.open(io.BytesIO(raw))
        img.load()
    except Exception:
        raise HTTPException(400, '이미지를 열 수 없습니다')
    started = time.time()
    with _lock:
        lines, script = read_lines(img)
    # 검은 창에서 요청이 들어왔는지 바로 볼 수 있게 남긴다
    kind = '번체' if script == 'tra' else '간체'
    print(f'[{time.strftime("%H:%M:%S")}] 사진 {img.width}x{img.height} → {len(lines)}줄 읽음 ({kind}, {time.time() - started:.1f}초)')
    return {'lines': lines, 'script': script}


if __name__ == '__main__':
    load_reader()
    print(f'OCR 서버 실행 중: http://127.0.0.1:{PORT}  (이 창을 닫으면 서버가 꺼집니다)')
    uvicorn.run(app, host='127.0.0.1', port=PORT, log_level='warning')
