import unittest
from nonebot_plugin_qqmusic import quality


class PlatformQualityLabelTest(unittest.TestCase):
    def test_api_label_wins(self):
        """API 回的 qualityLabel 是各平台原生名，优先。"""
        play = {"quality": "lossless", "qualityLabel": "网易云 无损"}
        self.assertEqual(quality.platform_quality_label(play), "网易云 无损")

    def test_qq_options_match(self):
        """QQ 曲：API 不给 qualityLabel 时按 qualityOptions 的档位名取。"""
        play = {
            "quality": "flac",
            "qualityOptions": [
                {"value": "auto", "label": "自动（自适配最高可用）"},
                {"value": "flac", "label": "无损 FLAC"},
            ],
        }
        self.assertEqual(quality.platform_quality_label(play), "无损 FLAC")

    def test_external_options_not_qq_table(self):
        """外部平台的 qualityOptions 用自己的档位名，不许被 QQ 表改写。"""
        play = {
            "quality": "lossless",
            "qualityOptions": [
                {"value": "auto", "label": "自动（该平台最高可用）"},
                {"value": "standard", "label": "标准 128K"},
                {"value": "lossless", "label": "无损"},
            ],
        }
        self.assertEqual(quality.platform_quality_label(play), "无损")

    def test_legacy_fallback_qq_table(self):
        """老 API 什么标签都没给：QQ 表兜底（仅 QQ 档位有意义）。"""
        self.assertEqual(quality.platform_quality_label({"quality": "flac"}), "无损 FLAC")
        self.assertEqual(
            quality.platform_quality_label({"quality": "hires"}), "Hi-Res"
        )

    def test_unknown_value_passthrough(self):
        """认不出的值原样回显，不硬翻。"""
        self.assertEqual(quality.platform_quality_label({"quality": "weird"}), "weird")

    def test_empty(self):
        self.assertEqual(quality.platform_quality_label({}), "")
        self.assertEqual(quality.platform_quality_label(None), "")
        self.assertEqual(
            quality.platform_quality_label({"quality": "flac", "qualityLabel": "  "}), "无损 FLAC"
        )

    def test_requested_label_from_payload(self):
        """失败回显也按平台自己的口径：从 API 失败回包的 qualityOptions 取。"""
        payload = {"qualityOptions": [
            {"value": "auto", "label": "自动（该平台最高可用）"},
            {"value": "dolby", "label": "杜比全景声（要大会员）"},
            {"value": "flac", "label": "FLAC 无损（要大会员）"},
        ]}
        self.assertEqual(quality.requested_quality_label("dolby", payload), "杜比全景声（要大会员）")
        self.assertEqual(quality.requested_quality_label("flac", payload), "FLAC 无损（要大会员）")
        # ApiError.payload 的 {raw: 回包} 形状
        self.assertEqual(quality.requested_quality_label("dolby", {"raw": payload}), "杜比全景声（要大会员）")
        # QQ 曲失败回包：qualityOptions 是 QQ 档位名
        self.assertEqual(
            quality.requested_quality_label("flac", {"qualityOptions": [{"value": "flac", "label": "无损 FLAC"}]}),
            "无损 FLAC",
        )

    def test_requested_label_fallbacks(self):
        """没有 qualityOptions 时不编：回落 QQ 表 / 原样。"""
        self.assertEqual(quality.requested_quality_label("weird", None), "weird")
        self.assertEqual(quality.requested_quality_label("auto", {}), "自动适配")
        self.assertEqual(quality.requested_quality_label("flac", {"tip": "x"}), "无损 FLAC")
        self.assertEqual(quality.requested_quality_label("", None), "")


if __name__ == "__main__":
    unittest.main()
