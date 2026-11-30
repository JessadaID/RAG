#!/usr/bin/env bash
set -euo pipefail

MODEL_DIR="${RERANKER_MODEL_DIR:-/models/bge-reranker-v2-m3}"
HF_REPO="${RERANKER_HF_REPO:-onnx-community/bge-reranker-v2-m3-ONNX}"
ONNX_FILE="${RERANKER_ONNX_FILE:-onnx/model_int8.onnx}"

export RERANKER_MODEL_DIR="${MODEL_DIR}"
export RERANKER_HF_REPO="${HF_REPO}"
export RERANKER_ONNX_FILE="${ONNX_FILE}"

# Clean up any stale cache/temp files left by prior interrupted downloads.
rm -rf "${MODEL_DIR}/.cache"
find "${MODEL_DIR}" -type f -name "*.tmp" -delete 2>/dev/null || true

download_hf_file() {
  local filename="$1"
  local target="${MODEL_DIR}/${filename}"
  if [ -s "${target}" ]; then
    return 0
  fi

  mkdir -p "$(dirname "${target}")"
  local url="https://huggingface.co/${HF_REPO}/resolve/main/${filename}"
  local tmp_file="${target}.tmp"
  echo "Downloading ${url} -> ${target}..."

  if [ -n "${HF_TOKEN:-}" ]; then
    curl -fL --retry 3 --retry-delay 2 --connect-timeout 15 \
      -H "Authorization: Bearer ${HF_TOKEN}" \
      -o "${tmp_file}" "${url}"
  else
    curl -fL --retry 3 --retry-delay 2 --connect-timeout 15 \
      -o "${tmp_file}" "${url}"
  fi

  mv "${tmp_file}" "${target}"
}

for req_file in \
  "${ONNX_FILE}" \
  "tokenizer.json" \
  "config.json" \
  "tokenizer_config.json" \
  "special_tokens_map.json"; do
  download_hf_file "${req_file}"
done

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "${SCRIPT_DIR}"
exec uvicorn server:app --host 0.0.0.0 --port "${PORT:-8000}"
