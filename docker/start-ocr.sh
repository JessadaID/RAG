#!/usr/bin/env bash
set -euo pipefail

MODEL_DIR="/models"
BASE_URL="https://huggingface.co/iapp/OpenThai2.1-OCR-Markdown-20261118-GGUF/resolve/main"
MODEL_FILE="${MODEL_DIR}/openthai2.1-ocr-markdown-q8_0.gguf"
MMPROJ_FILE="${MODEL_DIR}/mmproj-openthai2.1-ocr-markdown-f16.gguf"

mkdir -p "${MODEL_DIR}"

if [ ! -f "${MODEL_FILE}" ]; then
  echo "Downloading OpenThai 2.1 OCR Markdown GGUF (Q8_0)..."
  curl -fL -C - "${BASE_URL}/openthai2.1-ocr-markdown-q8_0.gguf" -o "${MODEL_FILE}"
fi

if [ ! -f "${MMPROJ_FILE}" ]; then
  echo "Downloading OpenThai 2.1 MMProj (F16)..."
  curl -fL -C - "${BASE_URL}/mmproj-openthai2.1-ocr-markdown-f16.gguf" -o "${MMPROJ_FILE}"
fi

exec /usr/local/bin/llama-server \
  -m "${MODEL_FILE}" \
  --mmproj "${MMPROJ_FILE}" \
  --host 0.0.0.0 \
  --port 8000 \
  --jinja \
  -c 16384 \
  -ngl 99
