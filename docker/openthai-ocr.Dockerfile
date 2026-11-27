FROM nvidia/cuda:13.0.0-devel-ubuntu24.04 AS builder

ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
    git cmake build-essential ca-certificates libcurl4-openssl-dev \
    && rm -rf /var/lib/apt/lists/*

# CUDA driver stub for build-time linking
RUN test -f /usr/local/cuda/lib64/stubs/libcuda.so \
    && ln -sf /usr/local/cuda/lib64/stubs/libcuda.so \
              /usr/local/cuda/lib64/stubs/libcuda.so.1

ENV LIBRARY_PATH=/usr/local/cuda/lib64/stubs

WORKDIR /src

RUN git clone --depth 1 -b nemotron-parse \
    https://github.com/iapp-technology/llama.cpp.git

RUN cmake -S /src/llama.cpp -B /src/llama.cpp/build \
      -DCMAKE_BUILD_TYPE=Release \
      -DLLAMA_USE_PREBUILT_UI=OFF \
      -DBUILD_SHARED_LIBS=ON \
      -DGGML_CUDA=ON \
      -DCMAKE_CUDA_ARCHITECTURES="121" \
      -DCMAKE_EXE_LINKER_FLAGS="-Wl,-rpath-link,/usr/local/cuda/lib64/stubs" \
    && cmake --build /src/llama.cpp/build -j 2 --target llama-server

RUN mkdir -p /opt/llama/bin /opt/llama/lib \
    && cp /src/llama.cpp/build/bin/llama-server /opt/llama/bin/ \
    && find /src/llama.cpp/build -name "*.so*" \
       -exec cp -P {} /opt/llama/lib/ \;

# Runtime stage
FROM nvidia/cuda:13.0.0-runtime-ubuntu24.04

ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update && apt-get install -y --no-install-recommends \
    curl ca-certificates libgomp1 libcurl4 \
    && rm -rf /var/lib/apt/lists/*

COPY --from=builder /opt/llama/bin/llama-server /usr/local/bin/llama-server
COPY --from=builder /opt/llama/lib/ /usr/local/lib/

RUN ldconfig

COPY docker/start-ocr.sh /usr/local/bin/start-ocr.sh
RUN chmod +x /usr/local/bin/start-ocr.sh

VOLUME ["/models"]

EXPOSE 8000

ENTRYPOINT ["/usr/local/bin/start-ocr.sh"]
