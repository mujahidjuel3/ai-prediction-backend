"""Private ML API for staged academic model training and inference."""
from __future__ import annotations

import argparse
import hmac
import json
import os
import shutil
import tempfile
import threading
import uuid

from pathlib import Path
from typing import Any, Literal

import joblib
import pandas as pd

from fastapi import FastAPI, Header, HTTPException
from pydantic import BaseModel, ConfigDict, Field, field_validator

from train import train


ARTIFACT_DIR = Path(os.environ.get("ML_ARTIFACT_DIR", "artifacts"))
MODEL_PATH = ARTIFACT_DIR / "model.joblib"
METADATA_PATH = ARTIFACT_DIR / "metadata.json"

SERVICE_TOKEN = os.environ.get("ML_SERVICE_TOKEN", "")
VALIDATED_TRAINING_ENABLED = (
    os.environ.get("ML_VALIDATED_TRAINING_ENABLED", "false").lower() == "true"
)

TRAINING_LOCK = threading.Lock()

DEMO_DISCLAIMER = (
    "DEMO / SYNTHETIC: These outputs are from synthetic data for demonstration "
    "only. They are not institutionally validated student risk predictions."
)

VALIDATED_DISCLAIMER = (
    "STAGED MODEL: Institutional validation and separate approval are required "
    "before production activation or student-facing use."
)

app = FastAPI(title="Academic Sentinel ML", version="0.2.0")


class PredictionInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    features: dict[str, float | int | str | None]


class TrainingInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    csv: str = Field(min_length=100, max_length=5_000_000)
    target: str = Field(min_length=1, max_length=120)
    target_definition: str = Field(min_length=20, max_length=500)
    features: list[str] = Field(min_length=1, max_length=50)
    positive_label: str = Field(min_length=1, max_length=80)

    student_column: str | None = None
    time_column: str | None = None
    unique_key: list[str] | None = Field(default=None, max_length=10)

    test_size: float = Field(default=0.2, ge=0.1, le=0.4)
    seed: int = Field(default=2026, ge=1, le=999999)

    data_mode: Literal["synthetic_demo", "validated_model"]

    @field_validator("csv")
    @classmethod
    def validate_csv_size(cls, value: str) -> str:
        if len(value.encode("utf-8")) > 5_000_000:
            raise ValueError("CSV content exceeds the 5 MB limit")
        return value

    @field_validator("features")
    @classmethod
    def validate_features(cls, value: list[str]) -> list[str]:
        if len(value) != len(set(value)):
            raise ValueError("Feature names must be unique")
        if any(not item.strip() for item in value):
            raise ValueError("Feature names cannot be empty")
        return value


def require_service_token(token: str | None) -> None:
    if (
        not SERVICE_TOKEN
        or token is None
        or not hmac.compare_digest(token, SERVICE_TOKEN)
    ):
        raise HTTPException(
            status_code=401,
            detail="Internal service authentication failed",
        )


def load_model() -> tuple[Any, dict[str, Any]] | None:
    """Load only the active root artifact, never a staged candidate."""
    if not MODEL_PATH.is_file() or not METADATA_PATH.is_file():
        return None

    metadata = json.loads(METADATA_PATH.read_text(encoding="utf-8"))
    model = joblib.load(MODEL_PATH)
    return model, metadata


def public_metadata(metadata: dict[str, Any]) -> dict[str, Any]:
    result = dict(metadata)
    result.setdefault("operatingMode", "unknown")
    result.setdefault("isSynthetic", False)
    result.setdefault(
        "disclaimer",
        "Model metadata does not declare an approved operating mode.",
    )
    return result


@app.get("/health/live")
def live() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/health/ready")
def ready() -> dict[str, Any]:
    loaded = load_model()

    if loaded is None:
        return {
            "status": "model_required",
            "modelAvailable": False,
            "operatingMode": "none",
            "isSynthetic": False,
            "disclaimer": "No active model is available.",
        }

    metadata = public_metadata(loaded[1])

    return {
        "status": "ready",
        "modelAvailable": True,
        "operatingMode": metadata["operatingMode"],
        "isSynthetic": metadata["isSynthetic"],
        "disclaimer": metadata["disclaimer"],
        "modelVersion": metadata.get("modelVersion"),
    }


@app.get("/v1/model")
def model_metadata(
    x_ml_service_token: str | None = Header(default=None),
) -> dict[str, Any]:
    require_service_token(x_ml_service_token)

    loaded = load_model()

    if loaded is None:
        raise HTTPException(
            status_code=503,
            detail={
                "code": "MODEL_REQUIRED",
                "message": "No active model is available.",
            },
        )

    return {"data": public_metadata(loaded[1])}


@app.post("/v1/predict")
def predict(
    request: PredictionInput,
    x_ml_service_token: str | None = Header(default=None),
) -> dict[str, Any]:
    require_service_token(x_ml_service_token)

    loaded = load_model()

    if loaded is None:
        raise HTTPException(
            status_code=503,
            detail={
                "code": "MODEL_REQUIRED",
                "message": "No active model is available.",
            },
        )

    model, raw_metadata = loaded
    metadata = public_metadata(raw_metadata)

    features = metadata["features"]

    if set(request.features) != set(features):
        raise HTTPException(
            status_code=422,
            detail={
                "code": "FEATURE_SCHEMA_MISMATCH",
                "expected": features,
            },
        )

    frame = pd.DataFrame(
        [{key: request.features[key] for key in features}],
        columns=features,
    )

    prediction = model.predict(frame)[0]

    response: dict[str, Any] = {
        "modelVersion": metadata["modelVersion"],
        "prediction": str(prediction),
        "targetDefinition": metadata["targetDefinition"],
        "probabilityCalibrated": bool(
            metadata.get("probabilityCalibrated", False)
        ),
        "operatingMode": metadata["operatingMode"],
        "isSynthetic": metadata["isSynthetic"],
        "disclaimer": metadata["disclaimer"],
    }

    if response["probabilityCalibrated"] and hasattr(model, "predict_proba"):
        response["probabilities"] = {
            str(label): float(value)
            for label, value in zip(
                model.classes_,
                model.predict_proba(frame)[0],
                strict=True,
            )
        }

    return {"data": response}


@app.post("/v1/train")
def train_model(
    request: TrainingInput,
    x_ml_service_token: str | None = Header(default=None),
) -> dict[str, Any]:
    require_service_token(x_ml_service_token)

    if request.data_mode == "validated_model" and not VALIDATED_TRAINING_ENABLED:
        raise HTTPException(
            status_code=403,
            detail={
                "code": "VALIDATED_TRAINING_DISABLED",
                "message": (
                    "Validated-model training requires explicit server-side "
                    "approval configuration."
                ),
            },
        )

    if not TRAINING_LOCK.acquire(blocking=False):
        raise HTTPException(
            status_code=409,
            detail={
                "code": "TRAINING_IN_PROGRESS",
                "message": "Another training operation is already running.",
            },
        )

    run_id = uuid.uuid4().hex
    stage_dir = ARTIFACT_DIR / "staged" / run_id

    try:
        ARTIFACT_DIR.mkdir(parents=True, exist_ok=True)
        stage_dir.mkdir(parents=True, exist_ok=False)

        with tempfile.TemporaryDirectory(prefix="academic-sentinel-") as temp:
            csv_path = Path(temp) / "dataset.csv"
            csv_path.write_text(request.csv, encoding="utf-8")

            args = argparse.Namespace(
                csv=csv_path,
                target=request.target,
                target_definition=request.target_definition,
                features=",".join(request.features),
                positive_label=request.positive_label,
                student_column=request.student_column,
                time_column=request.time_column,
                unique_key=(
                    ",".join(request.unique_key)
                    if request.unique_key
                    else None
                ),
                output=stage_dir,
                seed=request.seed,
                test_size=request.test_size,
            )

            metadata = train(args)

        operating_mode = request.data_mode
        is_synthetic = operating_mode == "synthetic_demo"
        disclaimer = (
            DEMO_DISCLAIMER if is_synthetic else VALIDATED_DISCLAIMER
        )

        artifact_version_dir = stage_dir.relative_to(
            ARTIFACT_DIR
        ).as_posix()

        metadata.update({
            "runId": run_id,
            "operatingMode": operating_mode,
            "isSynthetic": is_synthetic,
            "disclaimer": disclaimer,
            "artifactVersionDir": artifact_version_dir,
        })

        (stage_dir / "metadata.json").write_text(
            json.dumps(metadata, indent=2, allow_nan=False),
            encoding="utf-8",
        )

        result = {
            "trainingStatus": "STAGED",
            "runId": run_id,
            "modelVersion": metadata["modelVersion"],
            "modelSha256": metadata["modelSha256"],
            "dataSha256": metadata["dataSha256"],
            "trainRows": metadata["trainRows"],
            "testRows": metadata["testRows"],
            "artifactVersionDir": artifact_version_dir,
            "operatingMode": operating_mode,
            "isSynthetic": is_synthetic,
            "features": metadata["features"],
            "targetDefinition": metadata["targetDefinition"],
            "metrics": metadata["metrics"],
            "candidateMetrics": metadata["candidateMetrics"],
            "dataQuality": metadata["dataQuality"],
            "probabilityCalibrated": metadata["probabilityCalibrated"],
            "disclaimer": disclaimer,
        }

        return {"data": result}

    except ValueError as exc:
        shutil.rmtree(stage_dir, ignore_errors=True)
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    except HTTPException:
        shutil.rmtree(stage_dir, ignore_errors=True)
        raise

    except Exception as exc:
        shutil.rmtree(stage_dir, ignore_errors=True)
        raise HTTPException(
            status_code=500,
            detail="Training failed. Check the ML service logs.",
        ) from exc

    finally:
        TRAINING_LOCK.release()
