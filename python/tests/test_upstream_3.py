"""Route tag and verify_pin (openclaw-weixin 3.0 protocol)."""

from wechatbot.protocol import (
    VERIFY_PIN_BUSINESS_DATA,
    ILinkApi,
    _common_headers,
    cradle_hostname,
    post_headers,
)


def test_cradle_hostname():
    assert cradle_hostname("10086") == "g10086"
    assert cradle_hostname("g10086") == "g10086"
    assert cradle_hostname(" ") is None


def test_route_appends_cradle_hostname():
    api = ILinkApi(route_tag="10086")
    assert api._route("https://a/ilink/bot/getupdates") == (
        "https://a/ilink/bot/getupdates?_cradle_hostname=g10086"
    )
    assert api._route("https://a/x?bot_type=3").endswith("?bot_type=3&_cradle_hostname=g10086")
    assert ILinkApi()._route("https://a/x") == "https://a/x"


def test_headers():
    assert _common_headers("10086")["SKRouteTag"] == "10086"
    assert "SKRouteTag" not in _common_headers()
    qr = post_headers(None, None)
    assert qr["AuthorizationType"] == "ilink_bot_token" and "Authorization" not in qr


def test_verify_pin_business_data():
    assert VERIFY_PIN_BUSINESS_DATA == "eyJ2ZXJpZnlfcGluIjoxfQ=="
