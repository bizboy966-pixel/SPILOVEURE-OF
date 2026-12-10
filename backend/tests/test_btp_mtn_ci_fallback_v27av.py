"""Deposit activations must use the merchant's live catalog code exactly."""
import pathlib

from biztranspay import OPERATORS


def test_ci_operator_labels_remain_for_catalog_display_only():
    ci = OPERATORS["CI"]
    assert ci["currency"] == "XOF"
    assert {operator["code"] for operator in ci["operators"]} == {
        "mtn_ci", "orange_ci", "moov_ci", "wave_ci",
    }


def test_deposit_submission_uses_exact_live_catalog_code_without_alias_retry():
    source = pathlib.Path(__file__).resolve().parents[1].joinpath("biztranspay.py").read_text(encoding="utf-8")
    activation = source.split("async def biztranspay_activation(", 1)[1].split(
        '@api.get("/admin/biztranspay/catalog")', 1,
    )[0]
    assert 'fetch_catalog(db, "deposit", strict=True)' in activation
    assert 'row["code"] == data.operator' in activation
    assert "candidate_codes" not in activation
    assert "_build_candidate_codes" not in activation


def test_other_countries_remain_registered():
    for country, minimum_operators in [("TG", 2), ("BJ", 3), ("BF", 3)]:
        assert len(OPERATORS[country]["operators"]) >= minimum_operators
