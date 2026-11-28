FROM node:24-bookworm-slim
# yt-dlp is not pinned on purpose: YouTube and TikTok change often, and every rebuild brings the latest fix.
# curl-cffi lets it look like a browser, which TikTok requires. The image libraries are pinned to the tested versions.
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg ca-certificates python3-pip fonts-noto-color-emoji \
    && pip install --no-cache-dir --break-system-packages --root-user-action=ignore "yt-dlp[default,curl-cffi]" \
       onnxruntime==1.32.0 opencv-python-headless==5.1.0.95 pillow==13.0.0 numpy==2.4.6 \
    && rm -rf /var/lib/apt/lists/*
# Background removal and saliency (rembg's ONNX models), face detection (OpenCV YuNet) and the caption font (Anton, OFL).
# Each download is checked against its known hash before the image is built.
RUN mkdir -p /opt/models && cd /opt/models && python3 -c "import urllib.request as r; [r.urlretrieve(u, n) for u, n in [\
('https://github.com/danielgatis/rembg/releases/download/v0.0.0/isnet-general-use.onnx', 'isnet-general-use.onnx'), \
('https://github.com/danielgatis/rembg/releases/download/v0.0.0/u2netp.onnx', 'u2netp.onnx'), \
('https://github.com/opencv/opencv_zoo/raw/main/models/face_detection_yunet/face_detection_yunet_2023mar.onnx', 'yunet.onnx'), \
('https://github.com/google/fonts/raw/main/ofl/anton/Anton-Regular.ttf', 'Anton-Regular.ttf')]]" \
    && printf '%s  %s\n' \
       60920e99c45464f2ba57bee2ad08c919a52bbf852739e96947fbb4358c0d964a isnet-general-use.onnx \
       309c8469258dda742793dce0ebea8e6dd393174f89934733ecc8b14c76f4ddd8 u2netp.onnx \
       8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4 yunet.onnx \
       a4ba3a92350ebb031da0cb47630ac49eb265082ca1bc0450442f4a83ab947cab Anton-Regular.ttf | sha256sum -c - \
    && chmod 644 /opt/models/*
ENV VISION_MODELS=/opt/models
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund && npm cache clean --force
COPY --chown=node:node src ./src
COPY --chown=node:node index.js LICENSE LICENSE.sound-sticker THIRD_PARTY_NOTICES.md ./
RUN mkdir -p /app/data && chown node:node /app/data
USER node
ENV NODE_ENV=production SESSION_DIR=/app/data/session
CMD ["node", "index.js"]
