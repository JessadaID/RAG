FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

RUN apt-get update && apt-get install -y --no-install-recommends \
    curl \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY reranker_service/requirements.txt /app/requirements.txt
RUN pip install --no-cache-dir -r /app/requirements.txt

COPY reranker_service/server.py reranker_service/start.sh /app/
RUN chmod +x /app/start.sh

VOLUME ["/models"]
EXPOSE 8000
ENTRYPOINT ["/app/start.sh"]
