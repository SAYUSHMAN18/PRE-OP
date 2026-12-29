"""Versioned capture order for the two loader checklist profiles."""

from datetime import datetime

GUIDE_VERSION = "loader-capture-v1"
CAB = {
    "cat-966m": {"door", "seat-belt", "visibility", "fire-controls", "emergency-locks"},
    "komatsu-wa500": {"door", "seat-belt", "visibility", "fire-controls"},
}


def plan_for(machine):
    cab = CAB.get(machine["id"])
    if cab is None:
        return None
    cat = machine["id"] == "cat-966m"
    return {
        "version": GUIDE_VERSION,
        "stages": [
            _stage(
                machine,
                "identity",
                "Identify operator and asset",
                "Confirm your name, job role and the asset displayed from the QR label.",
                lambda i: i["section"] == "Inspection details"
                and i["id"]
                not in {"begin-hours", "end-hours", "postop-by", "postop-time"},
            ),
            _stage(
                machine,
                "safety-pre",
                "Safety-Pre",
                "Capture the Safety-Pre observations under your approved site procedure.",
                lambda i: i["section"] == "Safety-Pre",
            ),
            _stage(
                machine,
                "exterior",
                "Exterior walkaround",
                (
                    "Show the CAT loader’s tires, articulation, frame and attachment."
                    if cat
                    else "Show the Komatsu loader’s tires, body, frame and attachment."
                ),
                lambda i: i["section"] == "Visual",
            ),
            _stage(
                machine,
                "cab",
                "Cab and hour meter",
                (
                    "Show the cab, restraints, visibility and CAT emergency controls."
                    if cat
                    else "Show the cab, restraints, visibility and Komatsu fire controls."
                ),
                lambda i: i["id"] in cab or i["id"] == "begin-hours",
            ),
            _stage(
                machine,
                "fluids",
                "Fluids and lubrication",
                "Show the accessible level indicators and say the exact readings and units.",
                lambda i: i["section"] in {"Fluids", "Lubrication"},
            ),
            _stage(
                machine,
                "running",
                "Functional checks",
                (
                    "Record approved CAT functional checks and instrument readings when permitted."
                    if cat
                    else "Record approved Komatsu functional checks and instrument readings when permitted."
                ),
                lambda i: i["section"] == "Pre-Op" and i["id"] not in cab,
            ),
            _stage(
                machine,
                "close",
                "Post-operation closeout",
                "Return after operation for Safety-Post, Post-Op and any event or supervisor notes.",
                lambda i: i["section"]
                in {
                    "Safety-Post",
                    "Post-Op",
                    "Safety Events",
                    "Supervisor Report",
                    "Telematics Event",
                }
                or i["id"] in {"end-hours", "postop-by", "postop-time"},
            ),
        ],
    }


def _stage(machine, stage_id, title, cue, includes):
    return {
        "id": stage_id,
        "title": title,
        "cue": cue,
        "itemIds": [item["id"] for item in machine["items"] if includes(item)],
    }


def valid_timestamp(value):
    if not isinstance(value, str) or not 20 <= len(value) <= 35:
        return False
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00")).tzinfo is not None
    except ValueError:
        return False


def validate_guide(machine, guide, record):
    plan = machine.get("guidedPlan")
    if (
        not plan
        or not isinstance(guide, dict)
        or set(guide) - {"version", "stageId", "identity", "checkpoints"}
        or guide.get("version") != plan["version"]
    ):
        raise ValueError("Invalid guided inspection version.")
    ids = [stage["id"] for stage in plan["stages"]]
    markers = guide.get("checkpoints")
    if guide.get("stageId") not in ids or not isinstance(markers, dict):
        raise ValueError("Unknown guided inspection stage.")
    identity = guide.get("identity")
    if identity is not None and (
        not isinstance(identity, dict)
        or set(identity) != {"name", "designation", "declaredAt"}
        or any(
            not isinstance(identity[key], str)
            or not 1 <= len(identity[key].strip()) <= 100
            for key in ("name", "designation")
        )
        or not valid_timestamp(identity["declaredAt"])
    ):
        raise ValueError("Enter the operator name and designation to confirm identity.")
    completed = []
    for stage_id, marker in markers.items():
        if (
            stage_id not in ids
            or not isinstance(marker, dict)
            or set(marker) - {"status", "reason", "markedAt", "frameId"}
            or not {"status", "reason", "markedAt"} <= marker.keys()
            or marker["status"] not in ("captured", "deferred")
            or not isinstance(marker["reason"], str)
            or not valid_timestamp(marker["markedAt"])
            or len(marker["reason"]) > 500
            or (marker["status"] == "deferred" and not marker["reason"].strip())
            or (marker["status"] == "captured" and marker["reason"])
        ):
            raise ValueError("Invalid stage checkpoint or missing deferral reason.")
        if stage_id == "identity" and (not identity or marker["status"] != "captured"):
            raise ValueError("Confirm identity to begin the guided walkaround.")
        if "frameId" in marker and (
            stage_id == "identity"
            or marker["status"] == "deferred"
            or not isinstance(marker["frameId"], str)
        ):
            raise ValueError("Invalid stage snapshot reference.")
        if stage_id != "identity" and marker["status"] == "captured":
            frames = record.get("walkthrough", {}).get("videoSnapshots", [])
            frame_id = marker.get("frameId")
            if not frame_id or not any(
                frame.get("id") == frame_id
                and frame.get("guidedStageId") == stage_id
                and not frame.get("captureWarning")
                for frame in frames
            ):
                raise ValueError(
                    "Capture a usable snapshot for this stage before continuing."
                )
        completed.append(ids.index(stage_id))
    if (
        sorted(completed) != list(range(len(completed)))
        or ids.index(guide["stageId"]) != min(len(completed), len(ids) - 1)
        or (identity and "identity" not in markers)
    ):
        raise ValueError("Guided checkpoints must follow the machine’s capture order.")


def guided_summary(machine, record):
    guide = record.get("guided")
    if not guide:
        return None
    entries = record["entries"]
    stages = []
    for stage in machine["guidedPlan"]["stages"]:
        checkpoint = guide["checkpoints"].get(stage["id"], {})
        stages.append(
            {
                "id": stage["id"],
                "title": stage["title"],
                "status": checkpoint.get("status", "pending"),
                "reason": checkpoint.get("reason", ""),
                "markedAt": checkpoint.get("markedAt"),
                "frameId": checkpoint.get("frameId"),
                "total": len(stage["itemIds"]),
                "reviewed": sum(
                    bool(entries.get(item_id, {}).get("confirmed"))
                    for item_id in stage["itemIds"]
                ),
            }
        )
    summary = {"version": guide["version"], "stages": stages}
    if guide.get("identity"):
        summary["identity"] = {
            **guide["identity"],
            "source": "operator declaration",
            "machineId": machine["id"],
            "assetId": machine["assetId"],
        }
    return summary
