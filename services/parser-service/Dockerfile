FROM python:3.12-slim-bookworm
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends \
      tesseract-ocr tesseract-ocr-chi-sim tesseract-ocr-eng libgl1 libglib2.0-0 \
    && rm -rf /var/lib/apt/lists/*
RUN useradd -m -u 10001 parser
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
COPY server.py LICENSES.md ./
USER parser
EXPOSE 8081
CMD ["python3", "server.py"]
