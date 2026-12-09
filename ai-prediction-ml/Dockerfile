# Academic Sentinel ML — private inference/training host.
# Bakes labeled synthetic_demo artifacts only. Not an institutional production model.
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    ML_ARTIFACT_DIR=/home/artifacts \
    ML_OPERATING_MODE=synthetic_demo

WORKDIR /app

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY app/ ./app/
COPY train.py ./train.py

# Expected runtime paths: $ML_ARTIFACT_DIR/model.joblib and metadata.json
# (.dockerignore keeps only the synthetic demo bundle under artifacts/)
RUN mkdir -p /home/artifacts/versions
COPY artifacts/model.joblib artifacts/metadata.json /home/artifacts/
COPY artifacts/versions/ /home/artifacts/versions/

# Fail the image build if synthetic labels are missing or wrong.
RUN python -c "import json, pathlib; \
root = pathlib.Path('/home/artifacts'); \
assert (root / 'model.joblib').is_file(), 'model.joblib missing'; \
meta = json.loads((root / 'metadata.json').read_text(encoding='utf-8')); \
assert meta.get('isSynthetic') is True, 'artifact must be labeled isSynthetic=true'; \
assert meta.get('operatingMode') == 'synthetic_demo', 'artifact must be operatingMode=synthetic_demo'; \
print('synthetic_demo artifacts verified:', meta.get('modelVersion'))"

# No ML_SERVICE_TOKEN baked in — set at runtime from the secret store.
EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=25s --retries=3 \
  CMD python -c "import json,sys,urllib.request; \
r=urllib.request.urlopen('http://127.0.0.1:8000/health/ready', timeout=4); \
body=json.loads(r.read().decode()); \
sys.exit(0 if body.get('status')=='ready' and body.get('modelAvailable') else 1)"

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
