import copy, json, tempfile, unittest, uuid
from pathlib import Path
from app import Application, AppError
from inspection import route, assess, assess_item, combine_assessment, report

ROOT = Path(__file__).resolve().parents[1]
DATA = json.loads((ROOT / "checklists.json").read_text())
CAT = next(m for m in DATA["machines"] if m["id"] == "cat-966m")
KOM = next(m for m in DATA["machines"] if m["id"] == "komatsu-wa500")
BIKE = next(m for m in DATA["machines"] if m["id"] == "motorcycle-demo")
POLICY = DATA["scorePolicy"]


class RoutingTests(unittest.TestCase):
    def rows(self, text, section=None, machine=CAT):
        return route(machine, text, section)["observations"]

    def test_cross_section_faults_and_quantities(self):
        rows = self.rows(
            "Safety pre: unit is off. Visual: left front tire has a cut. Fluids: engine oil low, added 2 quarts. Post op: no new leaks. Safety events: no safety events."
        )
        self.assertEqual(
            [p["itemId"] for p in rows],
            ["unit-off", "tires", "engine-oil", "post-leaks", "safety-events"],
        )
        self.assertEqual(rows[2]["fluid"]["added"], 2)
        self.assertEqual(rows[2]["fluid"]["unit"], "qt")
        self.assertEqual(rows[1]["location"], "left front tire")
        self.assertTrue(rows[1]["reportedIssue"])
        self.assertFalse(rows[3]["reportedIssue"])
        self.assertFalse(rows[4]["reportedIssue"])

    def test_unqualified_duplicate_defaults_to_preop_and_post_context_wins(self):
        self.assertEqual(self.rows("Tires are fine.")[0]["itemId"], "tires")
        self.assertEqual(self.rows("Tires are fine.", "Visual")[0]["itemId"], "tires")
        self.assertEqual(
            self.rows("Tires are fine.", "Post-Op")[0]["itemId"], "post-tires"
        )

    def test_unknown_and_generic_all_good_never_fill_everything(self):
        rows = self.rows("Everything is good. The thing is off.")
        self.assertTrue(all(p["itemId"] is None for p in rows))

    def test_metadata_does_not_become_phase(self):
        self.assertEqual(
            [
                p["itemId"]
                for p in self.rows(
                    "Shift morning. Beginning hours 1234. Pre-op by Sam. Post-op time 17:30."
                )
            ],
            ["shift", "begin-hours", "preop-by", "postop-time"],
        )

    def test_negation_and_mixed_statement(self):
        for text in [
            "No leaks",
            "No visible cracks",
            "No visible cracks or damage",
            "No damage or leaks",
            "No near miss",
            "No missing guards",
            "Engine oil not low",
            "Tire is not damaged",
            "No fault codes",
            "No safety events",
        ]:
            self.assertFalse(assess(text)["reportedIssue"], text)
        rows = self.rows("Pre op: brakes do not work and horn is working.")
        self.assertEqual([p["itemId"] for p in rows], ["brakes", "alarms"])
        self.assertTrue(rows[0]["reportedIssue"])
        self.assertFalse(rows[1]["reportedIssue"])

    def test_uncertainty_is_not_pass(self):
        self.assertEqual(assess("Brakes not checked")["outcome"], "unknown")

    def test_explicit_positive_condition_gets_ok_disposition(self):
        for text in [
            "Front tire is good",
            "Brake lever is OK",
            "Engine oil level is normal",
            "Headlight is working perfectly",
            "No visible leaks",
        ]:
            result = assess(text)
            self.assertEqual(result["disposition"], "ok", text)
            self.assertFalse(result["reportedIssue"], text)
        self.assertEqual(assess("Tire inspected")["disposition"], "draft")
        self.assertEqual(assess("Brakes not checked")["disposition"], "unknown")
        self.assertEqual(assess("Front tire has a cut")["disposition"], "sr")

    def test_field_vocabulary_and_fuzzy_aliases(self):
        cases = {
            "Looking at the front left tyre, it is bald on the inside edge": "tires",
            "Hydraulic fluid reservoir is full": "hydraulic-oil",
            "Oil on dipstick is at the full mark": "engine-oil",
            "Radiater looks clean": "air-intake",
            "Extinguisher seal is intact": "fire",
        }
        for text, expected in cases.items():
            self.assertEqual(self.rows(text)[0]["itemId"], expected, text)

    def test_expanded_positive_vocabulary_and_natural_severity(self):
        for text in (
            "Oil is at the full mark",
            "Coolant is within spec",
            "Radiator looks good",
            "No signs of wear",
            "Checked and clear",
            "Nothing to report",
            "Hydraulic hose is not leaking",
        ):
            self.assertEqual(assess(text)["disposition"], "ok", text)
        self.assertEqual(assess("There is a small drip")["severity"], "minor")
        self.assertEqual(assess("The hose is cracked")["severity"], "moderate")
        self.assertEqual(assess("There is a heavy leak")["severity"], "major")
        self.assertEqual(
            assess("Brake failure, unsafe to operate")["severity"], "critical"
        )

    def test_active_item_context_skips_routing(self):
        result = assess_item(CAT, "hydraulic-oil", "It is at the full mark")
        self.assertEqual(result["itemId"], "hydraulic-oil")
        self.assertEqual(result["disposition"], "ok")

    def test_speech_visual_decision_matrix(self):
        positive = assess("Tire looks good")
        concern = {
            "condition": "concern",
            "possibleFault": "Visible cut",
            "severitySuggestion": "major",
        }
        conflict = combine_assessment(positive, concern)
        self.assertEqual(conflict["disposition"], "draft")
        self.assertTrue(conflict["conflict"])
        self.assertFalse(conflict["reportedIssue"])
        self.assertEqual(
            combine_assessment(assess("Tire has a cut"), {"condition": "normal"})[
                "disposition"
            ],
            "sr",
        )
        self.assertEqual(
            combine_assessment(assess("Tire inspected"), concern)["disposition"], "sr"
        )
        self.assertEqual(
            combine_assessment(positive, {"condition": "unknown", "adequate": False})[
                "disposition"
            ],
            "draft",
        )

    def test_motorcycle_voice_routes_named_checks_and_fault_language(self):
        rows = self.rows(
            "Front tire has a cut. Brake lever feels spongy. Rear tire not worn.",
            machine=BIKE,
        )
        self.assertEqual(
            [row["itemId"] for row in rows],
            ["bike-front-tire", "bike-brake-action", "bike-rear-tire"],
        )
        self.assertTrue(rows[0]["reportedIssue"])
        self.assertTrue(rows[1]["reportedIssue"])
        self.assertFalse(rows[2]["reportedIssue"])

    def test_decimal_and_spoken_quantity(self):
        self.assertEqual(
            self.rows("Engine oil low, added 0.5 gallons.")[0]["fluid"]["added"], 0.5
        )
        self.assertEqual(
            self.rows("Coolant low, added two quarts.")[0]["fluid"]["added"], 2
        )
        continuation = self.rows("Fluids. Engine oil is low. Added two quarts.")
        self.assertEqual(continuation[-1]["itemId"], "engine-oil")
        self.assertEqual(continuation[-1]["fluid"]["added"], 2)
        self.assertEqual(
            self.rows("Post operation. No new leaks.")[0]["itemId"], "post-leaks"
        )

    def test_first_person_fluid_quantity_continues_previous_check(self):
        rows = self.rows("Fluids. Engine oil is low. I added two quarts.")
        self.assertEqual([row["itemId"] for row in rows], ["engine-oil", "engine-oil"])
        self.assertEqual(rows[1]["fluid"]["added"], 2)
        self.assertEqual(rows[1]["fluid"]["unit"], "qt")

    def test_checklist_components_and_spoken_section_headings_route(self):
        rows = self.rows(
            "Stands & final inspection. Stand spring is loose. Warning lamp flickers.",
            machine=BIKE,
        )
        self.assertEqual(
            [row["itemId"] for row in rows],
            ["bike-stands", "bike-idle-warnings"],
        )
        self.assertTrue(rows[0]["reportedIssue"])
        self.assertTrue(rows[1]["reportedIssue"])

    def test_unsupported_units_retained_not_mislabeled(self):
        result = self.rows("Engine oil added 2 liters.")[0]
        self.assertNotIn("fluid", result)
        self.assertIn("liters", result["text"])

    def test_context_switch_and_unique_global_reference(self):
        rows = self.rows("Visual: tire cut. Engine oil low. Post op: tire normal.")
        self.assertEqual(
            [p["itemId"] for p in rows], ["tires", "engine-oil", "post-tires"]
        )

    def test_machine_specific_mapping(self):
        self.assertEqual(
            self.rows("Visual: belly pans loose.", machine=KOM)[0]["itemId"],
            "belly-pans",
        )
        self.assertIsNone(
            self.rows("Visual: belly pans loose.", machine=CAT)[0]["itemId"]
        )
        by_id = {i["id"]: i for i in CAT["items"]}
        self.assertEqual(by_id["post-cab"]["type"], "visual")
        self.assertTrue(by_id["post-tires"]["photoRequired"])
        self.assertFalse(by_id["post-chocks"]["sourceHighlighted"])
        self.assertTrue(by_id["post-chocks"]["critical"])

    def test_events_and_supervisor_not_synthetic_approval(self):
        rows = self.rows(
            "Safety events: near miss at left front. Telematics event: fault code E123. Supervisor post-op name Sam."
        )
        self.assertEqual(
            [p["itemId"] for p in rows],
            ["safety-events", "telematics-events", "supervisor-post-op-name"],
        )
        self.assertTrue(rows[0]["reportedIssue"])

    def test_actual_whisper_comma_punctuation_keeps_sections_separate(self):
        text = "This is a test, visual, the left front tire has a cut, fluids, engine oil is low, added two quarts, post operation, there are no new leaks"
        rows = self.rows(text)
        self.assertEqual(
            [p["itemId"] for p in rows], [None, "tires", "engine-oil", "post-leaks"]
        )
        self.assertEqual(rows[2]["fluid"]["added"], 2)
        self.assertFalse(rows[-1]["reportedIssue"])

    def test_negated_defect_list_is_not_split_into_false_fault(self):
        rows = self.rows("Visual: no damage and leaks.")
        self.assertEqual(len(rows), 1)
        self.assertFalse(rows[0]["reportedIssue"])


class ReportTests(unittest.TestCase):
    def session(self, entries=None):
        return {
            "id": str(uuid.uuid4()),
            "machineId": CAT["id"],
            "checklistVersion": DATA["version"],
            "activeIndex": 0,
            "entries": entries or {},
        }

    def test_blank_has_no_score_and_no_passes(self):
        r = report(CAT, self.session(), POLICY)
        self.assertIsNone(r["faultScore"])
        self.assertEqual(r["coverage"], 0)
        self.assertFalse(r["complete"])

    def test_fault_floor_and_draft_inclusion(self):
        s = self.session(
            {
                "tires": {
                    "claim": "Left front tire has cut",
                    "reportedIssue": True,
                    "severity": "minor",
                }
            }
        )
        r = report(CAT, s, POLICY)
        self.assertEqual(r["faultScore"], 75)
        self.assertEqual(len(r["faults"]), 1)
        self.assertFalse(r["faults"][0]["reviewed"])

    def test_report_counts_ok_sr_draft_and_uninspected_separately(self):
        s = self.session(
            {
                "tires": {
                    "claim": "Front tires are in perfect condition",
                    "outcome": "observed",
                    "evidenceDisposition": "ok",
                    "confirmed": True,
                },
                "brakes": {
                    "claim": "Brake pedal feels spongy",
                    "outcome": "fault",
                    "reportedIssue": True,
                    "evidenceDisposition": "sr",
                    "severity": "major",
                    "confirmed": True,
                },
                "engine-oil": {
                    "claim": "Engine oil checked",
                    "outcome": "observed",
                    "evidenceDisposition": "draft",
                    "confirmed": False,
                },
            }
        )
        r = report(CAT, s, POLICY)
        self.assertEqual(r["statusCounts"]["confirmedOk"], 1)
        self.assertEqual(r["statusCounts"]["serviceRequired"], 1)
        self.assertEqual(r["statusCounts"]["draft"], 1)
        self.assertEqual(r["statusCounts"]["uninspected"], r["required"] - 3)
        self.assertIn("1 confirmed OK, 1 service-required (SR), 1 draft", r["summary"])
        self.assertEqual(r["statusCounts"]["severity"]["major"], 1)
        self.assertIn("Service Required", r["verbalSummaryText"])
        self.assertTrue(r["readoutItems"])

    def test_weighted_rubric_and_metadata_exclusion(self):
        s = self.session(
            {
                "engine-oil": {
                    "claim": "Engine oil low",
                    "reportedIssue": True,
                    "severity": "moderate",
                },
                "coolant": {"claim": "Coolant normal"},
                "shift": {"claim": "Morning"},
            }
        )
        self.assertEqual(report(CAT, s, POLICY)["faultScore"], 25)

    def test_unknown_check_never_completes(self):
        self.assertIsNone(
            report(
                CAT,
                self.session(
                    {"brakes": {"claim": "Brakes not checked", "outcome": "unknown"}}
                ),
                POLICY,
            )["faultScore"]
        )
        baseline = self.session(
            {
                "engine-oil": {
                    "claim": "Oil low",
                    "reportedIssue": True,
                    "severity": "moderate",
                },
                "brakes": {"claim": "Not checked", "outcome": "unknown"},
            }
        )
        self.assertEqual(report(CAT, baseline, POLICY)["faultScore"], 50)
        with tempfile.TemporaryDirectory() as d:
            app = Application(ROOT, d)
            with self.assertRaises(AppError):
                app.validate_session(
                    self.session(
                        {
                            "brakes": {
                                "claim": "Brakes not checked",
                                "outcome": "unknown",
                                "confirmed": True,
                            }
                        }
                    )
                )

    def test_full_record_required_fields_and_pending_statement(self):
        s = self.session(
            {
                i["id"]: {"claim": "Reviewed test statement", "confirmed": True}
                for i in CAT["items"]
                if i["required"]
            }
        )
        self.assertTrue(report(CAT, s, POLICY)["complete"])
        s["walkthrough"] = {"observations": [{"text": "Unmapped concern"}]}
        self.assertFalse(report(CAT, s, POLICY)["complete"])

    def test_explicit_reviewed_resolution(self):
        s = self.session(
            {
                "tires": {
                    "claim": "Old cut reported; inspected as cosmetic",
                    "confirmed": True,
                    "outcome": "observed",
                    "reportedIssue": False,
                }
            }
        )
        self.assertEqual(report(CAT, s, POLICY)["faults"], [])

    def test_positive_speech_visual_conflict_stays_draft_not_sr(self):
        s = self.session(
            {
                "tires": {
                    "claim": "Tires look good",
                    "outcome": "observed",
                    "evidenceDisposition": "draft",
                    "evidenceConflict": True,
                    "conflictNote": "Speech and visual evidence disagree",
                    "result": {
                        "result": "mismatch",
                        "possibleFault": "Possible sidewall cut",
                    },
                }
            }
        )
        r = report(CAT, s, POLICY)
        self.assertEqual(r["faults"], [])
        self.assertEqual(r["statusCounts"]["draft"], 1)
        row = next(item for item in r["readoutItems"] if item["itemId"] == "tires")
        self.assertEqual(row["status"], "DRAFT")

    def test_api_report_recomputed_and_input_validation(self):
        with tempfile.TemporaryDirectory() as d:
            app = Application(ROOT, d)
            s = self.session(
                {
                    "engine-oil": {
                        "claim": "Engine oil low",
                        "reportedIssue": True,
                        "severity": "moderate",
                    }
                }
            )
            s["computedReport"] = {"faultScore": 0}
            app.dispatch("POST", "/api/session", {}, s)
            saved = app.store.latest(CAT["id"])
            self.assertEqual(saved["computedReport"]["faultScore"], 50)
            self.assertEqual(
                app.dispatch("POST", "/api/report", {}, s)["faultScore"], 50
            )
            with self.assertRaises(AppError):
                app.dispatch(
                    "POST",
                    "/api/route-observations",
                    {},
                    {"machineId": "wrong", "text": "abc"},
                )
            s["entries"]["engine-oil"]["severity"] = "invented"
            with self.assertRaises(AppError):
                app.validate_session(s)


if __name__ == "__main__":
    unittest.main()
