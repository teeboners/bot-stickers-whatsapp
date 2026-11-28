"""Image helpers the bot calls as a subprocess: draw text, remove a photo's background, find what matters.

    python3 vision.py text  --out OUT.png (--size 512x512 | --like FRAME.png) [--top T] [--bottom B] [--middle M]
    python3 vision.py nobg  --input IN --out OUT.png
    python3 vision.py focus FRAME.png [FRAME.png ...]       -> prints {"x":..,"y":..,"side":..,"why":".."}

Models and the font live in $VISION_MODELS (see the Dockerfile). Everything runs on the CPU.
"""
import argparse, json, os, re, sys

import numpy as np
from PIL import Image, ImageDraw, ImageFont

MODELS = os.environ.get('VISION_MODELS', '/opt/models')
FONT = os.path.join(MODELS, 'Anton-Regular.ttf')
EMOJI_FONT = os.environ.get('EMOJI_FONT', '/usr/share/fonts/truetype/noto/NotoColorEmoji.ttf')
EMOJI_RE = re.compile('([\U0001F000-\U0001FAFF☀-➿⬀-⯿️‍]+)')


# ---------- text ----------

def emoji_image(seq, size):
    # Noto Color Emoji only has bitmaps at 109 px: draw there, then scale to the line.
    im = Image.new('RGBA', (140 * len(seq), 160))
    ImageDraw.Draw(im).text((0, 0), seq, font=ImageFont.truetype(EMOJI_FONT, 109), embedded_color=True)
    box = im.getbbox()
    if not box:
        return Image.new('RGBA', (1, size))
    im = im.crop(box)
    return im.resize((max(1, round(im.width * size / im.height)), size), Image.LANCZOS)


def runs(line):
    return [(part, bool(EMOJI_RE.fullmatch(part))) for part in EMOJI_RE.split(line) if part]


def line_width(line, font, size):
    return sum(emoji_image(p, size).width if is_emoji else font.getlength(p) for p, is_emoji in runs(line))


def fit(text, box_w, box_h, max_size, min_size):
    """Largest font size whose word-wrapped lines fit the box."""
    for size in range(max_size, min_size - 1, -2):
        font = ImageFont.truetype(FONT, size)
        lines, current = [], ''
        for word in text.split():
            candidate = (current + ' ' + word).strip()
            if not current or line_width(candidate, font, size) <= box_w:
                current = candidate
            else:
                lines.append(current)
                current = word
        lines.append(current)
        if len(lines) * size * 1.12 <= box_h and all(line_width(l, font, size) <= box_w for l in lines):
            return size, font, lines
    font = ImageFont.truetype(FONT, min_size)
    return min_size, font, [text]


def draw_block(canvas, text, box, max_size, min_size, valign):
    x0, y0, box_w, box_h = box
    size, font, lines = fit(text, box_w, box_h, max_size, min_size)
    line_h = size * 1.12
    y = y0 + {'top': 0, 'middle': (box_h - line_h * len(lines)) / 2, 'bottom': box_h - line_h * len(lines)}[valign]
    draw = ImageDraw.Draw(canvas)
    stroke = max(2, size // 9)
    for line in lines:
        x = x0 + (box_w - line_width(line, font, size)) / 2
        for part, is_emoji in runs(line):
            if is_emoji:
                em = emoji_image(part, size)
                canvas.alpha_composite(em, (int(x), int(y + size * 0.08)))
                x += em.width
            else:
                draw.text((x, y), part, font=font, fill='white', stroke_width=stroke, stroke_fill='black')
                x += font.getlength(part)
        y += line_h


def face_boxes(rgb):
    import cv2
    h, w = rgb.shape[:2]
    detector = cv2.FaceDetectorYN.create(os.path.join(MODELS, 'yunet.onnx'), '', (w, h), 0.8)
    _, faces = detector.detect(cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR))
    return [] if faces is None else [tuple(float(v) for v in f[:4]) for f in faces]


def cmd_text(args):
    if args.like:
        like = Image.open(args.like).convert('RGB')
        w, h = like.size
    else:
        w, h = (int(v) for v in args.size.split('x'))
        like = None
    canvas = Image.new('RGBA', (w, h))
    margin = round(w * 0.04)
    if args.middle:
        draw_block(canvas, args.middle, (margin, margin, w - 2 * margin, h - 2 * margin), round(h * 0.3), 18, 'middle')
    else:
        top, bottom = args.top or '', args.bottom or ''
        band = round(h * 0.3)
        # A face under the top text would be covered: then everything goes to the bottom.
        if top and like is not None and any(fy < h * 0.33 for _, fy, _, _ in face_boxes(np.array(like))):
            top, bottom = '', f'{top} {bottom}'.strip()
            band = round(h * 0.42)
        max_size, min_size = max(18, round(min(w, h) / 7)), max(12, round(min(w, h) / 22))
        if top:
            draw_block(canvas, top, (margin, margin, w - 2 * margin, band), max_size, min_size, 'top')
        if bottom:
            draw_block(canvas, bottom, (margin, h - margin - band, w - 2 * margin, band), max_size, min_size, 'bottom')
    canvas.save(args.out)


# ---------- background ----------

def saliency_mask(img, model, size, mean, std):
    import onnxruntime as ort
    options = ort.SessionOptions()
    options.intra_op_num_threads = 4
    session = ort.InferenceSession(os.path.join(MODELS, model), options, providers=['CPUExecutionProvider'])
    arr = np.array(img.convert('RGB').resize(size, Image.LANCZOS), dtype=np.float64)
    arr = (arr / max(arr.max(), 1e-6) - mean) / std
    pred = session.run(None, {session.get_inputs()[0].name: arr.transpose(2, 0, 1)[None].astype(np.float32)})[0][:, 0]
    pred = (pred - pred.min()) / max(pred.max() - pred.min(), 1e-6)
    return np.array(Image.fromarray((np.squeeze(pred) * 255).astype(np.uint8), 'L').resize(img.size, Image.LANCZOS))


def cmd_nobg(args):
    import cv2
    img = Image.open(args.input).convert('RGB')
    alpha = saliency_mask(img, 'isnet-general-use.onnx', (1024, 1024), np.array([0.5, 0.5, 0.5]), np.array([1.0, 1.0, 1.0]))
    alpha = np.where(alpha >= 96, 255, 0).astype(np.uint8)  # drops semi-transparent haze
    count, labels, stats, _ = cv2.connectedComponentsWithStats((alpha > 0).astype(np.uint8), 8)
    if count > 1:  # keeps the main figures, drops small leftovers
        areas = stats[1:, cv2.CC_STAT_AREA]
        alpha = np.where(np.isin(labels, 1 + np.nonzero(areas >= areas.max() * 0.15)[0]), 255, 0).astype(np.uint8)
    if not alpha.any():
        sys.exit(3)
    out = img.convert('RGBA')
    out.putalpha(Image.fromarray(cv2.GaussianBlur(alpha, (3, 3), 0)))
    out.crop(out.getbbox()).save(args.out)


# ---------- focus ----------

def cmd_focus(args):
    frames = [np.array(Image.open(p).convert('RGB')) for p in args.frames]
    h, w = frames[0].shape[:2]
    side = min(w, h)
    faces = [f for frame in frames for f in face_boxes(frame)]
    if faces:
        x1 = min(f[0] for f in faces); x2 = max(f[0] + f[2] for f in faces)
        y1 = min(f[1] for f in faces); y2 = max(f[1] + f[3] for f in faces)
        if x2 - x1 <= side * 0.9 and y2 - y1 <= side * 0.9:
            cx, cy, why = (x1 + x2) / 2, (y1 + y2) / 2 + side * 0.1, 'caras'
        else:  # faces too far apart for one square: keep the main (largest) one whole
            main = max(faces, key=lambda f: f[2] * f[3])
            cx, cy, why = main[0] + main[2] / 2, main[1] + main[3] / 2 + side * 0.1, 'cara principal'
    else:
        mask = np.max([saliency_mask(Image.fromarray(f), 'u2netp.onnx', (320, 320), np.array([0.485, 0.456, 0.406]),
                                     np.array([0.229, 0.224, 0.225])) for f in frames], axis=0) > 128
        if mask.any():
            ys, xs = np.nonzero(mask)
            cx, cy, why = xs.mean(), ys.mean(), 'objeto principal'
        else:
            cx, cy, why = w / 2, h / 2, 'centro'
    x = int(min(max(cx - side / 2, 0), w - side)) & ~1
    y = int(min(max(cy - side / 2, 0), h - side)) & ~1
    print(json.dumps({'x': x, 'y': y, 'side': side & ~1, 'why': why}))


def main():
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest='cmd', required=True)
    text = sub.add_parser('text')
    text.add_argument('--out', required=True)
    text.add_argument('--size')
    text.add_argument('--like')
    text.add_argument('--top')
    text.add_argument('--bottom')
    text.add_argument('--middle')
    nobg = sub.add_parser('nobg')
    nobg.add_argument('--input', required=True)
    nobg.add_argument('--out', required=True)
    focus = sub.add_parser('focus')
    focus.add_argument('frames', nargs='+')
    args = parser.parse_args()
    {'text': cmd_text, 'nobg': cmd_nobg, 'focus': cmd_focus}[args.cmd](args)


if __name__ == '__main__':
    main()
