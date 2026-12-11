"""Tests train their own model from the sample dataset into a temp folder.

dataset.yaml changes on hackathon day; the tests must not, or `make deploy`
(which runs them first) would refuse every new dataset.
"""

import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]


@pytest.fixture(scope="session", autouse=True)
def sample_model(tmp_path_factory):
    out = tmp_path_factory.mktemp("model")
    subprocess.run(
        [sys.executable, str(ROOT / "backend" / "train.py"), "--config", str(ROOT / "data/samples/configs/qa.yaml"), "--out", str(out)],
        check=True,
        capture_output=True,
    )
    from app import main

    main.MODEL_DIR = out
    return out
