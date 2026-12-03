from wechatbot import protect_underscores


def test_protect_underscores():
    assert protect_underscores("EPS_manuscript_CN.pdf") == "EPS＿manuscript＿CN.pdf"
    assert (
        protect_underscores("run `my_func` then ```\na_b\n``` ok_1")
        == "run `my_func` then ```\na_b\n``` ok＿1"
    )
