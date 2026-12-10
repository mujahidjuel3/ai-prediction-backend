FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    ML_ARTIFACT_DIR=/home/artifacts

WORKDIR /app

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY app/ ./app/
COPY train.py ./train.py

RUN mkdir -p /home/artifacts

COPY artifacts/real-academic-model/model.joblib /home/artifacts/model.joblib
COPY artifacts/real-academic-model/metadata.json /home/artifacts/metadata.json

EXPOSE 8000

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
