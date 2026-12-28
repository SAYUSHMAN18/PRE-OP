"""Local, reviewable speech routing and deterministic inspection reporting.

No generative model is required. Only explicit field references are auto-routed;
unresolved text remains in the review queue, never silently discarded.
"""

import re
import hashlib
from difflib import SequenceMatcher

VERSION = "local-context-routing-v2"
SEVERITIES = {"minor": 0.25, "moderate": 0.5, "major": 0.75, "critical": 1.0}
ALIASES = {
    "shift": ["shift"],
    "begin-hours": [
        "beginning equipment hours",
        "beginning hours",
        "starting hours",
        "start hours",
        "beginning meter",
    ],
    "end-hours": [
        "ending equipment hours",
        "ending hours",
        "end hours",
        "ending meter",
    ],
    "preop-by": ["pre op by", "pre op inspector", "pre op operator"],
    "postop-by": ["post op by", "post op inspector", "post op operator"],
    "preop-time": ["pre op date", "pre op time"],
    "postop-time": ["post op date", "post op time"],
    "unit-off": [
        "unit is turned off",
        "unit turned off",
        "unit is off",
        "engine is off",
        "engine off",
    ],
    "wheels-chocked": [
        "wheels are chocked",
        "wheels chocked",
        "wheel chocks",
        "chock wheels",
    ],
    "master-off": ["master switch"],
    "access-clear": ["steps", "ladders", "handrails", "free of debris"],
    "locked-out": ["locked out", "lockout", "lock out"],
    "damage": [
        "visible cracks",
        "visible damage",
        "entire unit",
        "frame",
        "dent",
        "dents",
        "bent",
        "scratched",
        "rust",
        "corrosion",
        "corroded",
    ],
    "tires": [
        "tires",
        "tire",
        "tyres",
        "tyre",
        "wheel lugs",
        "lug nuts",
        "valve caps",
        "chains",
        "tread depth",
        "tire tread",
        "tyre tread",
        "sidewall",
        "sidewalls",
        "flat tire",
        "flat tyre",
        "low pressure",
        "bald tire",
        "bald tyre",
        "inside edge",
        "outside edge",
        "front left tire",
        "front right tire",
        "rear left tire",
        "rear right tire",
    ],
    "bucket": ["bucket", "boom", "teeth", "shanks", "cutting edge"],
    "retrieval": ["retrieval", "cables", "hooks"],
    "leaks": [
        "leak",
        "leaks",
        "leaking",
        "leakage",
        "dripping",
        "seeping",
        "seep",
        "puddle",
        "oil puddle",
        "fluid on ground",
        "wet underneath",
        "wet under",
    ],
    "air-intake": ["air intake", "radiator"],
    "fire": [
        "fire extinguisher",
        "extinguisher",
        "fire suppression",
        "fire system",
        "fire extinguisher present",
        "extinguisher charged",
        "extinguisher full",
        "extinguisher pin",
        "extinguisher seal",
    ],
    "guards": ["guards", "guard"],
    "fuel-cap": ["fuel cap", "fuel tank cap"],
    "cab": ["cab cleanliness", "cab is clean", "cab clean", "cab dirty"],
    "access": ["steps", "ladders", "platforms", "handrails"],
    "belly-pans": ["belly pans", "belly pan"],
    "fire-wrapping": ["fire wrapping", "wrapping protection"],
    "engine-oil": [
        "engine oil",
        "oil level",
        "oil on dipstick",
        "dipstick reading",
        "oil reservoir",
        "oil looks good",
        "oil is dark",
        "oil is clean",
        "oil is black",
    ],
    "coolant": [
        "coolant",
        "coolant level",
        "coolant reservoir",
        "antifreeze",
        "cooling system",
    ],
    "hydraulic-oil": [
        "hydraulic oil",
        "hydraulic fluid",
        "hydraulic fluid reservoir",
        "hydraulic reservoir",
        "hydraulic level",
        "hyd oil",
        "hyd fluid",
    ],
    "transmission-oil": ["transmission oil", "transmission fluid"],
    "def": ["diesel exhaust fluid", "def"],
    "fuel": ["fuel level", "fuel"],
    "lube-points": [
        "manifolds",
        "axles",
        "cylinders",
        "pins",
        "lift arms",
        "trunion",
        "trunnion",
        "grease points",
        "lubrication points",
    ],
    "grease-system": [
        "grease system",
        "grease hoses",
        "grease hose",
        "greasing system",
    ],
    "remove-locks": ["remove locks", "locks removed", "lock removal"],
    "door": ["door", "hinges", "latches", "handles"],
    "seat-belt": ["seat belt", "seatbelt", "safety belt", "seat"],
    "visibility": ["visibility", "windows", "mirrors", "windshield wipers", "wipers"],
    "engine-on": [
        "engine on",
        "engine is running",
        "engine running",
        "engine started",
        "motor on",
    ],
    "lights-on": ["lights on", "lights are on"],
    "panel-gauges": ["panel warning", "gauges", "gauge", "instrument panel"],
    "scale": ["scale system", "scale"],
    "emergency-locks": ["emergency shut down", "emergency shutdown", "emergency stop"],
    "fire-controls": ["fire actuation", "actuation controls"],
    "brakes": [
        "parking brake",
        "brakes",
        "brake",
        "brake pedal",
        "pedal feel",
        "pedal is soft",
        "brake feel",
        "parking brake works",
        "parking brake applied",
    ],
    "controls": [
        "controls and labels",
        "steering",
        "directional controls",
        "implement controls",
    ],
    "alarms": [
        "back up alarm",
        "backup alarm",
        "travel alarm",
        "horn",
        "cameras",
        "camera",
    ],
    "air-conditioning": ["air conditioning", "heater", "ac"],
    "running-walkaround": [
        "running walk around",
        "running walkaround",
        "remove wheel chocks",
    ],
    "warning-lights": [
        "warning lights",
        "beacon",
        "headlights",
        "tail lights",
        "brake lights",
        "reverse lights",
        "all lights working",
        "lights functional",
    ],
    "other": ["other concern", "other observation"],
    "abnormal": [
        "abnormal sound",
        "abnormal vibration",
        "abnormal smoke",
        "vibration",
        "smoke",
        "unusual noise",
    ],
    "post-shutdown": [
        "idle",
        "shut engine",
        "shutdown",
        "shut down",
        "engine off",
        "set brake",
        "switch off",
    ],
    "post-secure-cab": [
        "secure cab",
        "clean cab",
        "clean windows",
        "trash",
        "cab secured",
    ],
    "post-chocks": ["chock wheels", "wheels chocked", "wheel chocks"],
    "post-tires": [
        "tires",
        "tire",
        "tyres",
        "tyre",
        "wheel lugs",
        "valve caps",
        "chains",
    ],
    "post-leaks": ["leak", "leaks", "leaking", "damage"],
    "post-bucket": ["bucket", "boom", "teeth", "shanks", "cutting edge"],
    "post-attachment": ["quick attachment", "attachment assembly", "fork"],
    "post-lower-equipment": [
        "lower work equipment",
        "equipment to ground",
        "equipment lowered",
    ],
    "post-scale": ["scale system", "scale"],
    "post-other": ["other concern", "other observation"],
    "post-cab": ["cab cleanliness", "cab is clean", "cab clean", "cab dirty"],
    "safety-events": [
        "safety event",
        "safety events",
        "near miss",
        "near misses",
        "injury",
        "incident",
    ],
    "telematics-events": ["telematics", "fault code", "fault codes", "error code"],
}
for phase in ["pre-op", "post-op"]:
    for key, term in [("name", "name"), ("comment", "comment"), ("time", "time")]:
        ALIASES[f"supervisor-{phase}-{key}"] = [
            f'supervisor {phase.replace("-"," ")} {term}',
            f'{phase.replace("-"," ")} approver {term}',
        ]
ALIASES.update(
    {
        "bike-identity": [
            "bike identity",
            "registration",
            "number plate",
            "license plate",
        ],
        "bike-inspector": ["inspector name", "my name"],
        "bike-front-tire": [
            "front tire",
            "front tyre",
            "front tire tread",
            "front tyre tread",
            "front sidewall",
            "front wheel tire",
        ],
        "bike-rear-tire": [
            "rear tire",
            "rear tyre",
            "rear tire tread",
            "rear tyre tread",
            "rear sidewall",
            "back tire",
            "back tyre",
        ],
        "bike-tire-pressure": [
            "tire pressure",
            "tyre pressure",
            "front pressure",
            "rear pressure",
        ],
        "bike-wheels": ["wheel rims", "wheels", "spokes", "rim"],
        "bike-brake-hardware": [
            "brake pads",
            "brake discs",
            "brake lines",
            "brake hose",
        ],
        "bike-brake-action": [
            "brake action",
            "brake lever",
            "brake pedal",
            "brakes feel",
        ],
        "bike-steering": ["handlebars", "steering", "handgrips"],
        "bike-levers-cables": ["levers", "cables", "hoses"],
        "bike-throttle-cutoff": ["throttle", "kill switch", "engine cutoff"],
        "bike-headlight": ["headlight", "high beam", "low beam"],
        "bike-tail-brake-light": ["tail light", "brake light"],
        "bike-signals-horn": ["turn signals", "indicators", "horn"],
        "bike-mirrors-reflectors": ["mirrors", "reflectors"],
        "bike-wiring": ["wiring", "battery"],
        "bike-engine-oil": [
            "engine oil",
            "oil level",
            "oil sight glass",
            "dipstick",
            "dipstick reading",
            "oil on dipstick",
        ],
        "bike-brake-fluid": ["brake fluid", "brake reservoir"],
        "bike-coolant": ["coolant", "radiator"],
        "bike-fuel-leaks": ["fuel leak", "fuel line", "fuel tank"],
        "bike-frame-fasteners": ["frame", "fasteners", "bolts"],
        "bike-suspension": ["forks", "rear suspension", "rear shock"],
        "bike-drive": ["chain", "belt", "cvt cover", "sprocket"],
        "bike-seat-footrests": ["seat", "footrests", "guards"],
        "bike-stands": ["side stand", "center stand", "stands"],
        "bike-idle-warnings": ["warning lamps", "idle", "unusual noise"],
        "bike-final-concerns": ["final concerns", "unresolved concerns"],
    }
)
PHASES = {
    "safety pre": "Safety-Pre",
    "safety post": "Safety-Post",
    "visual": "Visual",
    "visuals": "Visual",
    "fluids": "Fluids",
    "lubrication": "Lubrication",
    "pre op": "Pre-Op",
    "post op": "Post-Op",
    "safety events": "Safety Events",
    "telematics event": "Telematics Event",
    "inspection details": "Inspection details",
    "supervisor report": "Supervisor Report",
    "tires wheels": "Tires & wheels",
    "controls brakes": "Controls & brakes",
    "lights electrics": "Lights & electrics",
    "oil fluids": "Oil & fluids",
    "chassis drive": "Chassis & drive",
    "stands final": "Stands & final",
}
PHASES.update(
    {
        "pre operation": "Pre-Op",
        "post operation": "Post-Op",
        "preop": "Pre-Op",
        "postop": "Post-Op",
        "safety pre operation": "Safety-Pre",
        "safety post operation": "Safety-Post",
    }
)


def norm(text):
    text = text.lower().replace("-", " ").replace("’", "'")
    text = text.replace("fluid's", "fluids")
    for old, new in [
        ("doesn't", "does not"),
        ("don't", "do not"),
        ("can't", "cannot"),
        ("won't", "will not"),
        ("isn't", "is not"),
        ("aren't", "are not"),
        ("wasn't", "was not"),
        ("weren't", "were not"),
    ]:
        text = text.replace(old, new)
    return re.sub(r"\s+", " ", re.sub(r"[^a-z0-9. ]", " ", text)).strip()


def has(text, phrase):
    return re.search(r"(?<!\w)" + re.escape(phrase) + r"(?!\w)", text) is not None


def item_aliases(item):
    aliases = ALIASES.get(item["id"], [])
    aliases = [*aliases, item.get("title", ""), item.get("sourceLabel", "")]
    aliases.extend(item.get("components", []))
    return list(dict.fromkeys(norm(alias) for alias in aliases if norm(alias)))


TOKEN_EQUIVALENTS = {
    "tyre": "tire",
    "tyres": "tire",
    "tires": "tire",
    "wheels": "wheel",
    "lights": "light",
    "headlamps": "headlight",
    "headlamp": "headlight",
    "reservoirs": "reservoir",
    "levels": "level",
}
ROUTE_FILLER = {
    "a",
    "an",
    "and",
    "are",
    "at",
    "check",
    "checking",
    "for",
    "i",
    "is",
    "it",
    "looking",
    "my",
    "of",
    "on",
    "the",
    "this",
    "to",
    "we",
}


def route_tokens(value):
    return [
        TOKEN_EQUIVALENTS.get(token, token)
        for token in norm(value).split()
        if token not in ROUTE_FILLER
    ]


def alias_match_score(text, alias):
    """Return a conservative exact/fuzzy score for field language."""
    if has(text, alias):
        return 100 + len(alias.split()) * 10 + len(alias) / 100
    spoken = route_tokens(text)
    wanted = route_tokens(alias)
    if not wanted or not spoken:
        return 0
    wanted_set, spoken_set = set(wanted), set(spoken)
    if wanted_set.issubset(spoken_set):
        return 85 + len(wanted) * 5
    # Long single component names tolerate a small ASR/spelling error. Short
    # generic words remain exact-only (for example oil/fuel).
    if len(wanted) < 2:
        if len(wanted[0]) < 6:
            return 0
        similarity = max(
            (SequenceMatcher(None, wanted[0], token).ratio() for token in spoken),
            default=0,
        )
        return 55 + similarity * 20 if similarity >= 0.86 else 0
    best = 0.0
    for size in range(max(1, len(wanted) - 1), min(len(spoken), len(wanted) + 1) + 1):
        for start in range(len(spoken) - size + 1):
            window = spoken[start : start + size]
            overlap = len(wanted_set & set(window)) / len(wanted_set | set(window))
            similarity = SequenceMatcher(
                None, " ".join(wanted), " ".join(window)
            ).ratio()
            if overlap >= 0.6 and similarity >= 0.84:
                best = max(best, 40 + similarity * 20 + overlap * 20 + len(wanted))
    return best


def assess(text, critical=False, administrative=False):
    """Suggest outcomes, never auto-confirm a check or infer an unspoken pass."""
    t = norm(text)
    if administrative:
        return {
            "outcome": "recorded",
            "disposition": "recorded",
            "severity": None,
            "reportedIssue": False,
        }
    if re.search(
        r"\b(not checked|not inspected|unable(?! to (?:steer|stop|brake))|could not(?! (?:steer|stop|brake))|cannot(?! (?:steer|stop|brake))|uncertain|unsure|not sure|maybe|possibly|not tested|not yet)\b",
        t,
    ):
        return {
            "outcome": "unknown",
            "disposition": "unknown",
            "severity": None,
            "reportedIssue": False,
        }
    # Remove only explicitly negated defect phrases, not the rest of the statement.
    defect = (
        r"(?:(?:visible|new|any|signs of)\s+)*"
        r"(?:leaks?|leakage|damage|cracks?|issues?|problems?|fault codes?|faults?|"
        r"safety events?|events?|incidents?|near miss(?:es)?|injury|defects?|"
        r"missing|broken|loose|cuts?|punctures?|wear|worn|corrosion|rust|"
        r"abnormal (?:sound|vibration|smoke))"
    )
    cleaned = re.sub(
        r"\b(?:no|without)\s+" + defect + r"(?:\s*(?:and|or)\s+" + defect + r")*\b",
        "",
        t,
    )
    cleaned = re.sub(
        r"\bnot\s+(?:leaking|cracked|cut|punctured|damaged|broken|loose|missing|low|empty|dirty|worn|bald|spongy|frayed|corroded|flickering|dim|sticking|binding)\b",
        "",
        cleaned,
    )
    # 'Low beam' describes a light mode, not a low-level fault.
    cleaned = re.sub(r"\blow[- ]beam\b", "dipped beam", cleaned)
    cleaned = re.sub(r"\bhigh[- ]beam\b", "main beam", cleaned)
    problem = bool(
        re.search(
            r"\b("
            r"leaks?|leaking|leakage|drip(?:s|ping)?|seep(?:s|ing)?|cracks?|cracked|cut|cuts|puncture|punctured|"
            r"torn|damaged|damage|broken|missing|loose|low|empty|fault|faults|"
            r"failed|fails|failure|defect|defective|problem|issue|unsafe|overheat\w*|"
            r"injury|injured|collision|near miss|incident|dirty|not working|not good|"
            r"not secured|not chocked|not off|(?:does|do) not work|not functioning|"
            r"not locked|needs service|service required|bald|worn|spongy|frayed|"
            r"corroded|flicker(?:s|ed|ing)?|sticking|binding|slipping|no brake light|"
            r"does not return|uneven wear|cannot (?:steer|stop|brake)|could not (?:steer|stop|brake)|"
            r"unable to (?:steer|stop|brake)|fire risk|not within (?:spec|limits|range)|"
            r"out of range|outside (?:spec|limits|range)|does not (?:look|appear|seem) (?:good|normal)|"
            r"not normal|not fine|not ok|not okay"
            r")\b",
            cleaned,
        )
    )
    # Event reporting is affirmative unless the operator explicitly says none.
    if re.search(r"\b(?:fault code|error code)\s+[a-z0-9]", cleaned):
        problem = True
    severity = None
    if problem:
        severity = "major" if critical else "moderate"
        if re.search(
            r"\b(small drip|slight seep|minor scratch|surface scratch|light wear)\b",
            cleaned,
        ):
            severity = "minor"
        if re.search(
            r"\b(dripping|leaking|cracked|worn|seeping)\b", cleaned
        ) and not re.search(
            r"\b(small drip|slight seep|minor scratch|surface scratch|light wear)\b",
            cleaned,
        ):
            severity = max((severity, "moderate"), key=lambda value: SEVERITIES[value])
        if re.search(
            r"\b(heavy leak|significant damage|badly worn|broken|severely damaged)\b",
            cleaned,
        ):
            severity = "major"
        if re.search(
            r"\b(critical|unsafe to operate|unsafe|fire risk|cannot (?:steer|stop|brake)|could not (?:steer|stop|brake)|unable to (?:steer|stop|brake)|injury|injured|collision|brake failure|brakes failed|brakes do not work)\b",
            cleaned,
        ):
            severity = "critical"
        explicit = [word for word in SEVERITIES if has(cleaned, word)]
        if explicit:
            natural_critical = severity == "critical"
            severity = max(explicit, key=lambda value: SEVERITIES[value])
            if natural_critical:
                severity = "critical"
            elif re.search(
                r"\b(heavy leak|significant damage|badly worn|broken|severely damaged)\b",
                cleaned,
            ):
                severity = max((severity, "major"), key=lambda value: SEVERITIES[value])
    positive = bool(
        re.search(
            r"\b(?:good|ok|okay|fine|normal(?:ly)?|perfect(?: condition)?|excellent|"
            r"serviceable|intact|secure|secured|clean|clear|full|within range|"
            r"at the full mark|within limits?|within spec(?:ification)?s?|in good condition|"
            r"looks good|appears good|looks fine|appears fine|within normal range|"
            r"within normal limits?|between marks|work(?:s|ing)?|operational|functions?|functioning|"
            r"no concerns?|no issues?|no problems?|no faults?|no defects?|"
            r"no (?:visible )?damage|no (?:visible )?cracks?|"
            r"no (?:visible )?leaks?|no (?:visible )?cuts?|no (?:visible )?punctures?|no corrosion|no rust|no visible defects?|not leaking|not cracked|"
            r"not damaged|not worn|not loose|no signs of wear|no signs of damage|"
            r"checked and good|checked and clear|all good|all clear|confirmed good|"
            r"confirmed clear|no issues found|nothing to report|free of debris)\b",
            t,
        )
    )
    return {
        "outcome": "fault" if problem else "observed",
        "disposition": "sr" if problem else "ok" if positive else "draft",
        "severity": severity,
        "reportedIssue": problem,
    }


def combine_assessment(speech_result, visual_result=None):
    """Merge speech and visible evidence without turning uncertainty into a pass."""
    speech = speech_result or {}
    visual = visual_result or None
    speech_disposition = speech.get("disposition", "draft")
    visual_problem = bool(
        visual
        and visual.get("adequate", True)
        and visual.get("relevant", True)
        and (
            visual.get("possibleFault")
            or visual.get("possibleConcern")
            or visual.get("condition") == "concern"
            or visual.get("unresolvedConcern")
        )
    )
    visual_ok = bool(
        visual
        and visual.get("adequate", True)
        and visual.get("checklistMatch") not in {"partial", "unclear", "conflict"}
        and not visual_problem
        and (visual.get("condition") == "normal" or visual.get("result") == "supports")
    )
    visual_unknown = bool(visual) and not visual_problem and not visual_ok
    severities = [
        value
        for value in (speech.get("severity"), (visual or {}).get("severitySuggestion"))
        if value in SEVERITIES
    ]
    severity = (
        max(severities, key=lambda value: SEVERITIES[value]) if severities else None
    )

    if speech_disposition == "sr" or speech.get("reportedIssue"):
        return {
            "outcome": "fault",
            "disposition": "sr",
            "severity": severity or "moderate",
            "reportedIssue": True,
            "conflict": False,
            "reason": "Operator speech reports a problem; the worse supported severity is retained.",
        }
    if speech_disposition == "ok":
        if visual_problem:
            return {
                "outcome": "observed",
                "disposition": "draft",
                "severity": severity,
                "reportedIssue": False,
                "conflict": True,
                "reason": "Speech and visual evidence disagree — operator review required.",
            }
        if visual_unknown:
            return {
                "outcome": "observed",
                "disposition": "draft",
                "severity": None,
                "reportedIssue": False,
                "conflict": False,
                "reason": "Speech is positive, but the image is inconclusive.",
            }
        return {
            "outcome": "observed",
            "disposition": "ok",
            "severity": None,
            "reportedIssue": False,
            "conflict": False,
            "reason": "Positive speech is supported, or no visual evidence was required.",
        }
    if visual_problem:
        return {
            "outcome": "fault",
            "disposition": "sr",
            "severity": severity or "moderate",
            "reportedIssue": True,
            "conflict": False,
            "reason": "Visual evidence shows a possible problem while speech is not conclusive.",
        }
    return {
        "outcome": "observed",
        "disposition": "draft",
        "severity": None,
        "reportedIssue": False,
        "conflict": False,
        "reason": "The available evidence is not deterministic enough to mark OK.",
    }


def entry_assessment(item, entry):
    """Recompute evidence decisions on the server; browser flags are suggestions.

    Operator-confirmed manual text resolution remains supported. A photo conflict
    requires an explicit resolution, and no severity can hide a worse photo.
    """
    speech = assess(
        entry.get("claim", ""),
        item.get("critical", False),
        item.get("type") == "administrative",
    )
    if item.get("type") == "administrative":
        return {**speech, "conflict": False, "reason": "Administrative value recorded."}
    explicit_fault = entry.get("speechReportedIssue") is True or (
        entry.get("speechReportedIssue") is None
        and (entry.get("reportedIssue") or entry.get("outcome") == "fault")
    )
    if explicit_fault:
        speech.update(reportedIssue=True, disposition="sr")
    elif (
        entry.get("confirmed")
        and entry.get("outcome") == "observed"
        and not entry.get("reportedIssue")
    ):
        # Existing records support reviewed resolutions such as cosmetic old damage.
        if speech["disposition"] == "sr" and speech.get("severity") != "critical":
            speech.update(reportedIssue=False, disposition="ok", severity=None)
    severity = entry.get("severity") or entry.get("speechSeverity")
    if severity in SEVERITIES and speech.get("severity") != "critical":
        speech["severity"] = severity
    visual_rows = entry.get("photoResults") or (
        [entry["result"]] if entry.get("result") else []
    )
    concerns = [
        row
        for row in visual_rows
        if isinstance(row, dict)
        and row.get("adequate", True)
        and row.get("relevant", True)
        and (
            row.get("possibleFault")
            or row.get("unresolvedConcern")
            or row.get("condition") == "concern"
        )
    ]
    visual = None
    if visual_rows:
        uncertain = any(
            not row.get("adequate", True)
            or row.get("result") in {"mismatch", "unable_to_verify"}
            or row.get("checklistMatch") in {"partial", "unclear", "conflict"}
            or row.get("condition") == "unknown"
            for row in visual_rows
        )
        visual_severities = [
            row.get("severitySuggestion")
            for row in concerns
            if row.get("severitySuggestion") in SEVERITIES
        ]
        visual = {
            "adequate": True,
            "condition": (
                "concern" if concerns else "unknown" if uncertain else "normal"
            ),
            "possibleFault": "; ".join(
                row.get("possibleFault")
                or row.get("unresolvedConcern")
                or row.get("visualObservation", "Concern")
                for row in concerns
            ),
            "severitySuggestion": (
                max(visual_severities, key=lambda x: SEVERITIES[x])
                if visual_severities
                else None
            ),
        }
    decision = combine_assessment(speech, visual)
    if decision["conflict"] and entry.get("visualConflictResolution") == "ok":
        decision.update(
            disposition="ok",
            reportedIssue=False,
            conflict=False,
            severity=None,
            reason="Operator resolved the visual conflict as OK; original evidence retained.",
        )
    if speech["outcome"] == "unknown" and not decision["reportedIssue"]:
        decision.update(outcome="unknown", disposition="unknown")
    return decision


def split_statements(text, machine=None):
    # Preserve decimal readings. Split joins only before an explicit field/phase term.
    # Generic defect words are not join boundaries: "no damage and leaks" keeps
    # its negation. STT often emits commas where the speaker changed sections.
    aliases = ALIASES.values()
    if machine:
        aliases = [item_aliases(item) for item in machine["items"]]
    starts = sorted(
        ({a for values in aliases for a in values} | set(PHASES))
        - {
            "leak",
            "leaks",
            "leaking",
            "leakage",
            "damage",
            "visible damage",
            "visible cracks",
            "free of debris",
            "all inspected areas",
            "visible condition",
        },
        key=len,
        reverse=True,
    )
    boundary = "|".join(re.escape(a).replace(r"\ ", r"[ -]+") for a in starts)
    prefix = r"(?:the\s+)?(?:(?:left|right|front|rear)\s+){0,2}"
    text = re.sub(
        r"(?:,\s*|\s+(?:and|but|then)\s+)(?=" + prefix + r"(?:" + boundary + r")\b)",
        "; ",
        text,
        flags=re.I,
    )
    return [
        p.strip()
        for p in re.split(r"(?<!\d)[.!?]+|[.!?]+(?!\d)|[;\n]+", text)
        if p.strip()
    ]


def route(machine, text, section=None):
    items = machine["items"]
    by_id = {i["id"]: i for i in items}
    current = section if section in {i["section"] for i in items} else None
    results = []
    last_item = None
    for raw in split_statements(text, machine):
        t = norm(raw)
        explicit = None
        # Header fields that contain pre-op/post-op must not become phase commands.
        administrative = any(
            has(t, a)
            for k, vals in ALIASES.items()
            if k in by_id and by_id[k]["type"] == "administrative"
            for a in vals
        )
        if not administrative:
            for name, phase in sorted(
                PHASES.items(), key=lambda p: len(p[0]), reverse=True
            ):
                if re.match(
                    r"^(?:(?:now|next|section|moving to)\s+)*(?:"
                    + re.escape(name)
                    + r")\b",
                    t,
                ):
                    current = explicit = phase
                    t = re.sub(
                        r"^(?:(?:now|next|section|moving to)\s+)*"
                        + re.escape(name)
                        + r"\s*",
                        "",
                        t,
                        count=1,
                    )
                    t = re.sub(
                        r"^(?:inspection|inspections|check|checks|walkaround|walk around|review)\b\s*",
                        "",
                        t,
                    )
                    break
        if not t:
            continue
        candidates = []
        for i in items:
            if (
                current
                and i["section"] != current
                and not (i["type"] == "administrative" and administrative)
                and i["section"] not in ["Safety Events", "Telematics Event"]
            ):
                continue
            matches = [(alias_match_score(t, a), a) for a in item_aliases(i)]
            matches = [match for match in matches if match[0]]
            if matches:
                score = max(match[0] for match in matches)
                candidates.append((score, i))
        candidates.sort(key=lambda p: p[0], reverse=True)
        if not candidates and current:
            # A clearly named field in another section can still be populated. Repeated
            # pre/post aliases remain tied and require explicit section context.
            for i in items:
                matches = [(alias_match_score(t, a), a) for a in item_aliases(i)]
                matches = [match for match in matches if match[0]]
                if matches:
                    candidates.append((max(match[0] for match in matches), i))
            candidates.sort(key=lambda p: p[0], reverse=True)
        chosen = None
        if candidates and (
            len(candidates) == 1 or candidates[0][0] > candidates[1][0] + 1
        ):
            chosen = candidates[0][1]
        elif candidates and not current:
            # During an ordinary walkaround, a duplicated pre/post component defaults
            # to its pre-operation row. Saying "post op" still switches the context.
            tied = [
                item for score, item in candidates if abs(score - candidates[0][0]) <= 1
            ]
            pre_rows = [
                item
                for item in tied
                if item["section"] not in {"Post-Op", "Safety-Post"}
            ]
            post_rows = [
                item for item in tied if item["section"] in {"Post-Op", "Safety-Post"}
            ]
            if len(pre_rows) == 1 and post_rows:
                chosen = pre_rows[0]
        if (
            not candidates
            and last_item
            and last_item["section"] == "Fluids"
            and re.match(
                r"^(?:(?:i|we)\s+)?(?:added|topped up)\s+(?:\d|one|two|three|four|five|half)",
                t,
            )
            and not explicit
        ):
            chosen = last_item
        if explicit in ["Safety Events", "Telematics Event"]:
            chosen = by_id[
                "safety-events" if explicit == "Safety Events" else "telematics-events"
            ]
        key = hashlib.sha256((str(len(results)) + raw).encode()).hexdigest()[:16]
        status = assess(
            raw,
            chosen.get("critical", False) if chosen else False,
            chosen and chosen["type"] == "administrative",
        )
        location = re.search(
            r"\b(?:(?:left|right)(?:\s+(?:front|rear))?|(?:front|rear)(?:\s+(?:left|right))?)(?:\s+(?:tire|wheel|side|hose|brake))?\b",
            t,
        )
        result = {
            "id": key,
            "text": raw,
            "itemId": chosen["id"] if chosen else None,
            "section": chosen["section"] if chosen else current,
            "title": chosen["title"] if chosen else "Needs assignment",
            "suggestedItems": [p[1]["id"] for p in candidates[:5]],
            "reason": (
                "Exact or fuzzy checklist field reference"
                if chosen
                else "Name the section and item, or assign this statement manually."
            ),
            "location": location[0] if location else "",
            **status,
        }
        if chosen and chosen["section"] == "Fluids":
            amount = re.search(
                r"\b(?:added|add|topped up)\s+(\d+(?:\.\d+)?)\s*(gallons?|gal|quarts?|qts?|liters?|litres?|l)\b",
                t,
            )
            words = {
                "one": "1",
                "two": "2",
                "three": "3",
                "four": "4",
                "five": "5",
                "half": "0.5",
            }
            if not amount:
                numeric = t
                for w, v in words.items():
                    numeric = re.sub(r"\b" + w + r"\b", v, numeric)
                amount = re.search(
                    r"\b(?:added|add|topped up)\s+(\d+(?:\.\d+)?)\s*(gallons?|gal|quarts?|qts?|liters?|litres?|l)\b",
                    numeric,
                )
            level = re.search(
                r"\b(low|full|empty|normal|within range|between marks)\b", t
            )
            if (
                amount
                and float(amount[1]) <= 10000
                and amount[2].startswith(("g", "q"))
            ):
                result["fluid"] = {
                    "added": float(amount[1]),
                    "unit": "gal" if amount[2].startswith("g") else "qt",
                    **({"level": level[0]} if level else {}),
                }
            elif level:
                result["fluid"] = {"level": level[0]}
        results.append(result)
        last_item = chosen
    return {
        "version": VERSION,
        "observations": results,
        "activeSection": current,
        "unmappedCount": sum(not r["itemId"] for r in results),
    }


def assess_item(machine, item_id, text):
    """Assess speech for the actively displayed row without rerouting it."""
    item = next((row for row in machine["items"] if row["id"] == item_id), None)
    if not item or not isinstance(text, str) or not text.strip():
        raise ValueError("A known checklist item and spoken observation are required.")
    status = assess(text, item.get("critical", False), item["type"] == "administrative")
    return {
        "itemId": item["id"],
        "section": item["section"],
        "title": item["title"],
        "text": text,
        "reason": "Active checklist item context",
        **status,
    }


def clip_needs_review(clip):
    return not clip.get("reviewed") and (
        not clip.get("transcribed")
        or clip.get("transcriptApplied") is False
        or clip.get("requiresReview")
    )


def note_needs_mapping(note):
    return bool(
        note.get("text", "").strip()
        and (
            note["text"] != note.get("mappedText")
            or note.get("section", "") != note.get("mappedSection", "")
        )
    )


def report(machine, session, policy):
    entries = session["entries"]
    faults = []
    sections = []
    weighted = 0.0
    denominator = 0.0
    critical_flags = []
    required = [i for i in machine["items"] if i.get("required", True)]
    observed = [
        i for i in required if entries.get(i["id"], {}).get("claim", "").strip()
    ]
    decisions = {
        i["id"]: entry_assessment(i, entries.get(i["id"], {})) for i in machine["items"]
    }
    reviewed = [
        i
        for i in required
        if entries.get(i["id"], {}).get("confirmed")
        and not decisions[i["id"]]["conflict"]
        and decisions[i["id"]]["outcome"] != "unknown"
    ]
    for section in dict.fromkeys(i["section"] for i in machine["items"]):
        rows = [i for i in machine["items"] if i["section"] == section]
        sections.append(
            {
                "section": section,
                "total": len(rows),
                "observed": sum(
                    bool(entries.get(i["id"], {}).get("claim", "").strip())
                    for i in rows
                ),
                "reviewed": sum(
                    bool(entries.get(i["id"], {}).get("confirmed")) for i in rows
                ),
            }
        )
    for i in machine["items"]:
        e = entries.get(i["id"], {})
        text = e.get("claim", "")
        scored = i.get("scored", True)
        if not text.strip():
            continue
        inferred = assess(text, i.get("critical", False), not scored)
        decision = decisions[i["id"]]
        is_fault = decision["reportedIssue"]
        # Unreviewed text can flag a concern; a reviewed explicit resolution can dismiss it.
        if not e.get("confirmed") and inferred["reportedIssue"]:
            is_fault = True
        weight = (
            policy["weights"]["highlighted"]
            if i.get("critical")
            else policy["weights"]["standard"]
        )
        known = e.get("outcome") != "unknown" and inferred["outcome"] != "unknown"
        if scored and (known or is_fault):
            denominator += weight
        if is_fault and scored:
            severity = (
                decision.get("severity")
                or inferred["severity"]
                or ("major" if i.get("critical") else "moderate")
            )
            weighted += weight * policy["severity"][severity]
            fault = {
                "itemId": i["id"],
                "section": i["section"],
                "title": i["title"],
                "observation": text,
                "location": e.get("faultLocation")
                or "See observation; exact location not established",
                "severity": severity,
                "weight": weight,
                "reviewed": bool(e.get("confirmed")),
                "safetyHighlighted": bool(
                    i.get("critical") or i.get("sourceHighlighted")
                ),
                "source": i["source"],
            }
            faults.append(fault)
            if i.get("critical") or severity == "critical":
                critical_flags.append(i["id"])
    walk = session.get("walkthrough", {})
    notes = [walk, *walk.get("history", [])]
    pending = [
        p
        for note in notes
        for p in note.get("observations", [])
        if not p.get("applied") and not p.get("dismissed")
    ]
    pending += [c for c in walk.get("audioClips", []) if clip_needs_review(c)]
    pending += [
        c
        for e in entries.values()
        for c in e.get("audioClips", [])
        if clip_needs_review(c)
    ]
    pending += [note for note in notes if note_needs_mapping(note)]
    complete = len(reviewed) == len(required) and not pending
    confirmed_ok = [
        i
        for i in required
        if entries.get(i["id"], {}).get("confirmed")
        and not decisions[i["id"]]["reportedIssue"]
        and not decisions[i["id"]]["conflict"]
        and entries.get(i["id"], {}).get("outcome") not in {"fault", "unknown"}
        and entries.get(i["id"], {}).get("evidenceDisposition") != "sr"
    ]
    draft_items = [
        i
        for i in required
        if entries.get(i["id"], {}).get("claim", "").strip()
        and (
            not entries.get(i["id"], {}).get("confirmed")
            or decisions[i["id"]]["conflict"]
        )
        and not decisions[i["id"]]["reportedIssue"]
    ]
    status_counts = {
        "confirmedOk": len(confirmed_ok),
        "serviceRequired": len(faults),
        "draft": len(draft_items),
        "uninspected": max(0, len(required) - len(observed)),
        "severity": {
            severity: sum(fault["severity"] == severity for fault in faults)
            for severity in SEVERITIES
        },
    }
    score = round(100 * weighted / denominator, 1) if denominator else None
    if score is not None and critical_flags:
        score = max(score, policy["criticalFloor"])
    faults.sort(
        key=lambda f: (
            not f["safetyHighlighted"],
            -SEVERITIES[f["severity"]],
            f["section"],
            f["title"],
        )
    )
    faults_by_id = {fault["itemId"]: fault for fault in faults}
    readout_items = []
    for item in machine["items"]:
        if item["type"] == "administrative":
            continue
        entry = entries.get(item["id"], {})
        fault = faults_by_id.get(item["id"])
        if fault:
            status = "SR"
            reason = fault["observation"]
            severity = fault["severity"]
        elif (
            entry.get("confirmed")
            and not decisions[item["id"]]["conflict"]
            and decisions[item["id"]]["outcome"] != "unknown"
        ):
            status = "OK"
            reason = entry.get("claim") or "confirmed good"
            severity = None
        else:
            status = "DRAFT"
            reason = (
                entry.get("conflictNote")
                or entry.get("evidenceDecisionReason")
                or entry.get("claim")
                or "not inspected"
            )
            severity = None
        readout_items.append(
            {
                "itemId": item["id"],
                "section": item["section"],
                "title": item["title"],
                "status": status,
                "severity": severity,
                "reason": reason,
                "safetyHighlighted": bool(
                    item.get("critical") or item.get("sourceHighlighted")
                ),
                "safety": bool(item.get("critical") or item.get("sourceHighlighted")),
                "conflict": decisions[item["id"]]["conflict"],
            }
        )
    readout_items.sort(
        key=lambda row: (
            (
                0
                if row["status"] == "SR" and row["safetyHighlighted"]
                else (
                    1 if row["status"] == "SR" else 2 if row["status"] == "DRAFT" else 3
                )
            ),
            -SEVERITIES.get(row.get("severity"), 0),
            row["section"],
            row["title"],
        )
    )
    readout_lines = [
        f"{'SAFETY ITEM — ' if row['status'] == 'SR' and row['safetyHighlighted'] else ''}"
        f"{row['section']} — {row['title']} — {row['status']}"
        f"{f' — {row['severity'].upper()}' if row.get('severity') else ''}: {row['reason']}"
        for row in readout_items
    ]
    severity_text = ", ".join(
        f"{status_counts['severity'][name]} {name}"
        for name in ("critical", "major", "moderate", "minor")
    )
    readout_lines.append(
        f"Totals: {status_counts['confirmedOk']} items OK, "
        f"{status_counts['serviceRequired']} Service Required ({severity_text}), "
        f"{status_counts['draft']} captured items still Draft, and "
        f"{status_counts['uninspected']} uninspected."
    )
    return {
        "policy": policy,
        "faultScore": score,
        "scoreStatus": (
            "Final record score" if complete else "Provisional — inspection incomplete"
        ),
        "scoreMeaning": (
            "Higher means more reported fault burden on observed scored checks. "
            "Unknown and uninspected fields are not passes. Highlighted-item "
            "concerns trigger the safety floor. This is not the source form "
            "score or operating clearance."
        ),
        "complete": complete,
        "required": len(required),
        "observed": len(observed),
        "reviewed": len(reviewed),
        "coverage": round(100 * len(reviewed) / len(required)),
        "pendingStatements": len(pending),
        "statusCounts": status_counts,
        "faults": faults,
        "criticalFlags": critical_flags,
        "readoutItems": readout_items,
        "verbalSummaryText": "\n".join(readout_lines),
        "readoutText": "\n".join(readout_lines),
        "sections": sections,
        "summary": (
            f"{machine['name']}: {len(reviewed)} of {len(required)} required fields "
            f"reviewed; {len(observed)} have observations. "
            f"{status_counts['confirmedOk']} confirmed OK, {status_counts['serviceRequired']} "
            f"service-required (SR), {status_counts['draft']} draft, and "
            f"{status_counts['uninspected']} uninspected required item(s). "
            f"{len(critical_flags)} highlighted/critical concern(s). "
            f"{len(pending)} dictated statement(s) need "
            "assignment or review. "
        )
        + (
            "Full record complete."
            if complete
            else "Inspection is incomplete; uninspected fields remain unknown."
        ),
    }
