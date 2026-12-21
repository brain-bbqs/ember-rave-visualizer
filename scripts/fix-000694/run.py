"""Rewrite a downloaded copy of dandiset 000694 into a root-level BIDS derivative, in place.

Each step is a no-op once applied, so this is safe on the original layout and on a fixed one.
Usage: python run.py <dandiset directory> <RAVE website commit>
"""

import json
import pathlib
import shutil
import sys

# RAVE's MNI152 coordinates are FreeSurfer's MNI305 coordinates under FreeSurfer's fixed MNI305-to-MNI152
# affine (threeBrain's MNI305_to_MNI152), which targets FSL's MNI152 template: BIDS's MNI152NLin6Asym.
SPACE = "MNI152NLin6Asym"

root = pathlib.Path(sys.argv[1])
sha = sys.argv[2]
repo = "https://github.com/rave-ieeg/rave-ieeg.github.io"
sources = {
    "sub-demo01": "posts/3dviewer/PAV080.csv",
    "sub-demo02": "posts/3dviewer/PAV081.csv",
    "sub-demo03": "data/viewers/electrodes/electrodes-dragdrop-template.csv",
}


def load(path):
    return json.loads(path.read_text())


def dump(path, data):
    path.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n")


# The dataset itself is the derivative: no derivatives/<pipeline>/ wrapper.
old = root / "derivatives" / "rave-pipeline"
if old.is_dir():
    shutil.copytree(old, root, dirs_exist_ok=True)
    shutil.rmtree(root / "derivatives")

description = load(root / "dataset_description.json")
description["Name"] = "RAVE Visualizer Demos"
description["DatasetType"] = "derivative"
description["Authors"] = list(dict.fromkeys([*description.get("Authors", []), "Cody Baker"]))
description["GeneratedBy"] = [
    {
        "Name": "RAVE",
        "Description": f"RAVE electrode tables in {SPACE} space, given BIDS name/x/y/z/size columns "
        "for the EMBER RAVE Visualizer (RAVE: https://rave.wiki).",
    }
]
description["SourceDatasets"] = [{"URL": f"{repo}/blob/{sha}/{path}", "Version": sha} for path in sources.values()]
dump(root / "dataset_description.json", description)

participants = root / "participants.json"
dump(participants, {"Description": "One mock participant per source RAVE electrode table.", **load(participants)})

# Name the exact template in file names instead of the generic space-MNI152 label.
for path in sorted(root.rglob("*space-MNI152_*")):
    path.rename(path.with_name(path.name.replace("space-MNI152_", f"space-{SPACE}_")))

# Inheritance: one sidecar at the root per file type instead of a copy per subject.
coordsystems = sorted(root.glob("sub-*/ses-*/ieeg/*_coordsystem.json"))
if coordsystems:
    dump(root / f"space-{SPACE}_coordsystem.json", load(coordsystems[0]))
coordsystem = root / f"space-{SPACE}_coordsystem.json"
dump(
    coordsystem,
    {
        **load(coordsystem),
        "iEEGCoordinateSystem": SPACE,
        "iEEGCoordinateSystemDescription": "FSL's MNI152 template, reached from FreeSurfer MNI305 coordinates "
        "by FreeSurfer's fixed MNI305-to-MNI152 affine, as RAVE exports them.",
    },
)
electrodes = sorted(root.glob("sub-*/ses-*/ieeg/*_electrodes.json"))
if electrodes:
    shared = root / f"space-{SPACE}_electrodes.json"
    merged = load(shared) if shared.exists() else {}
    for path in electrodes:
        for key, value in load(path).items():
            merged.setdefault(key, value)
    for column in ("x", "y", "z", "size"):
        merged.setdefault(column, {})["Format"] = "number"
    dump(shared, merged)
shared = root / f"space-{SPACE}_electrodes.json"
if shared.exists():
    dump(shared, {**load(shared), "SpatialReference": SPACE})
dump(
    root / "sessions.json",
    {
        "Description": "Each participant has a single mock session holding one RAVE electrode table; "
        "see README.md for its upstream source.",
        "session_id": {"Description": "Mock session identifier."},
    },
)
for path in coordsystems + electrodes + sorted(root.glob("sub-*/sub-*_sessions.json")):
    path.unlink()

readme = root / "README.md"
text = readme.read_text()
text = text.replace("# RAVE Visualizer demo derivatives", "# RAVE Visualizer Demos")
text = text.replace("This standalone BIDS derivative dataset", "This root-level BIDS derivative dataset")
text = text.replace(
    "Each source CSV is represented as a separate mock participant with one mock session:",
    "Each electrode table was converted from an upstream RAVE CSV (pinned to a fixed commit of the RAVE "
    "website repository) to a BIDS `_electrodes.tsv`, one mock participant with one mock session per source:",
)
text = text.replace(
    "| Participant | Session | Source file |\n| --- | --- | --- |",
    "| Participant | Session | Electrodes file (this dataset) | Upstream RAVE source |\n| --- | --- | --- | --- |",
)
for subject, path in sources.items():
    name = path.rsplit("/", 1)[1]
    text = text.replace(
        f"| `{subject}` | `ses-01` | `{name}` |",
        f"| `{subject}` | `ses-01` | `{subject}_ses-01_space-{SPACE}_electrodes.tsv` | [`{name}`]({repo}/blob/{sha}/{path}) |",
    )
text = text.replace("preserving every source RAVE column.", "preserving every column of the RAVE source.")
text = text.replace("_space-MNI152_electrodes.tsv`", f"_space-{SPACE}_electrodes.tsv`")
text = text.replace(
    "The BIDS coordinates are copied from the RAVE `MNI152_x`, `MNI152_y`, and `MNI152_z` columns used by the viewer.",
    f"The BIDS coordinates are copied from the RAVE `MNI152_x`, `MNI152_y`, and `MNI152_z` columns used by the viewer, which are in {SPACE} (FSL's MNI152).",
)
readme.write_text(text)
