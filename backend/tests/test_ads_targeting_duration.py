import pytest
from fastapi import HTTPException
from pydantic import ValidationError

import ads


def test_campaign_visibility_is_limited_to_selected_countries():
    ad = {"id": "ad-1", "user_id": "creator", "target_countries": ["BF", "CI"]}

    assert ads._can_user_view_ad(ad, {"id": "viewer-bf", "country": "bf"})
    assert ads._can_user_view_ad(ad, {"id": "creator", "country": "TG"})
    assert ads._can_user_view_ad(ad, {"id": "admin", "role": "admin", "country": "TG"})
    assert not ads._can_user_view_ad(ad, {"id": "viewer-tg", "country": "TG"})
    assert not ads._can_user_view_ad(ad, {"id": "viewer-no-country"})

    with pytest.raises(HTTPException) as denied:
        ads._require_ad_audience(ad, {"id": "viewer-tg", "country": "TG"})
    assert denied.value.status_code == 404


def test_campaign_duration_accepts_whole_days_from_two_to_one_year():
    assert ads.AdDuration(duration_days=2).duration_days == 2
    assert ads.AdDuration(duration_days=25).duration_days == 25
    assert ads.AdDuration(duration_days=365).duration_days == 365

    with pytest.raises(ValidationError):
        ads.AdDuration(duration_days=1)
    with pytest.raises(ValidationError):
        ads.AdDuration(duration_days=2.5)
    with pytest.raises(ValidationError):
        ads.AdDuration(duration_days=366)


def test_campaign_create_accepts_a_separate_name():
    ad = ads.AdCreate(
        title="Lancement produit",
        cover_image_url="/api/uploads/cover.jpg",
        video_url="/api/uploads/campaign.mp4",
        description="Découvrez le nouveau produit.",
        media_type="video",
    )

    assert ad.title == "Lancement produit"
