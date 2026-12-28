import unittest
from scripts.evaluate_speech import score, tokens, gate_failures


class EvaluationTests(unittest.TestCase):
    def test_moved_negation_and_downgraded_critical_fault_are_measured(self):
        metrics = score(
            [
                {
                    "reference": "No oil leak. Brakes broken",
                    "text": "Oil leak. No brakes broken",
                    "expectedMappings": [
                        {"itemId": "brakes", "outcome": "fault", "severity": "critical"}
                    ],
                    "mappings": [
                        {"itemId": "brakes", "outcome": "fault", "severity": "minor"}
                    ],
                }
            ]
        )
        self.assertEqual(metrics["negationErrors"], 0)
        self.assertGreater(metrics["negationScopeErrors"], 0)
        self.assertEqual(metrics["criticalFaultRecall"], 0)
        self.assertEqual(metrics["severityAccuracy"], 0)

    def test_release_gate_rejects_missing_metrics_and_protected_word_errors(self):
        metrics = score(
            [{"reference": "No oil leak at 12 psi", "text": "Oil leak at 20 psi"}]
        )
        failures = gate_failures(
            metrics,
            {
                "negationErrors": (0, False),
                "numberSequenceAccuracy": (1, True),
                "mappingPrecision": (0.98, True),
            },
        )
        self.assertEqual(len(failures), 3)

    def test_negation_loss_number_error_and_wrong_mapping_are_counted(self):
        result = score(
            [
                {
                    "reference": "No oil leak at 12 psi",
                    "text": "Oil leak at 20 psi",
                    "domainTerms": ["oil leak"],
                    "expectedMappings": [{"itemId": "oil", "outcome": "observed"}],
                    "mappings": [{"itemId": "oil", "outcome": "fault"}],
                }
            ]
        )
        self.assertEqual(result["wordErrors"], 2)
        self.assertEqual(result["negationErrorRate"], 1)
        self.assertEqual(result["numberSequenceAccuracy"], 0)
        self.assertEqual(result["mappingPrecision"], 0)
        self.assertEqual(result["mappingRecall"], 0)
        self.assertEqual(result["domainTermRecall"], 1)

    def test_noise_hallucination_and_missing_evaluation_categories(self):
        result = score(
            [
                {"reference": "", "text": "Thank you for watching"},
                {"reference": "", "text": ""},
            ]
        )
        self.assertEqual(result["hallucinationRate"], 0.5)
        self.assertIsNone(result["wer"])
        self.assertIsNone(result["mappingPrecision"])
        self.assertEqual(tokens("It isn’t 12.5"), ["it", "isn't", "12.5"])

    def test_negation_insertions_are_not_hidden(self):
        result = score([{"reference": "Oil leak", "text": "No oil leak"}])
        self.assertEqual(result["negationErrors"], 1)
        self.assertIsNone(result["negationErrorRate"])


if __name__ == "__main__":
    unittest.main()
