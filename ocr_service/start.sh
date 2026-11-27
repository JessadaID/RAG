#!/usr/bin/env bash
set -euo pipefail

MODEL_DIR="${OCR_MODEL_DIR:-/models/OpenThai2.1-OCR-Text}"
export OCR_MODEL_DIR="${MODEL_DIR}"

if [ ! -f "${MODEL_DIR}/runtime/line_engine.py" ]; then
  echo "Downloading iapp/OpenThai2.1-OCR-Text-20261118 to ${MODEL_DIR}..."
  python3 -c '
import os
from huggingface_hub import snapshot_download

snapshot_download(
    repo_id="iapp/OpenThai2.1-OCR-Text-20261118",
    local_dir=os.environ["OCR_MODEL_DIR"],
)
'
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "${SCRIPT_DIR}"
exec uvicorn server:app --host 0.0.0.0 --port "${PORT:-8000}"
