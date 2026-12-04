"""Restore pinned MediaPipe files for the image studio using Python 3."""
import base64
import hashlib
import io
import json
from pathlib import Path
import tarfile
from urllib.request import urlopen

vendor = Path(__file__).resolve().parents[1] / "prototype/character-fit/studio/vendor"
manifest = json.loads((vendor / "manifest.json").read_text(encoding="utf-8"))
source = json.loads((vendor / "package-source.json").read_text(encoding="utf-8"))["tarball"]
models = {item["file"]: item["url"] for item in manifest["analysisModels"]}
models["pose_landmarker_full.task"] = manifest["modelUrl"]
models["pose_landmarker_heavy.task"] = manifest["referenceAnalysisModelUrl"]


def download(url):
    with urlopen(url, timeout=120) as response:
        return response.read()


def valid(data, item):
    return len(data) == item["bytes"] and hashlib.sha256(data).hexdigest() == item["sha256"]


def main():
    archive = None
    try:
        for item in manifest["files"]:
            name = item["file"]
            path = (vendor / name).resolve()
            if not path.is_relative_to(vendor):
                raise ValueError("Invalid file path in manifest")
            if path.is_file() and valid(path.read_bytes(), item):
                continue
            if name in models:
                data = download(models[name])
            else:
                if archive is None:
                    package = download(source["tarball"])
                    digest = base64.b64encode(hashlib.sha512(package).digest()).decode()
                    if "sha512-" + digest != source["integrity"]:
                        raise ValueError("SDK archive integrity mismatch")
                    archive = tarfile.open(fileobj=io.BytesIO(package), mode="r:gz")
                member = archive.getmember("package/" + name)
                if not member.isfile():
                    raise ValueError("Expected a regular SDK file")
                data = archive.extractfile(member).read()
            if not valid(data, item):
                raise ValueError("Checksum mismatch for " + name)
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)
            print("Restored", name)
    finally:
        if archive is not None:
            archive.close()
    print("Vision assets verified")


if __name__ == "__main__":
    main()
