"""Optional real-browser smoke test (Python playwright and Chromium)."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import os
import threading
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]

class Handler(SimpleHTTPRequestHandler):
    def log_message(self, format_, *args):
        pass

# Exercise project-root links exactly as they behave under /bayes-trials/.
server = ThreadingHTTPServer(("127.0.0.1", 0), partial(Handler, directory=ROOT.parent))
threading.Thread(target=server.serve_forever, daemon=True).start()
base = f"http://127.0.0.1:{server.server_port}/{ROOT.name}/"
try:
    with sync_playwright() as pw:
        executable = os.environ.get("CHROMIUM")
        browser = pw.chromium.launch(executable_path=executable, args=["--no-sandbox"])
        page = browser.new_page(viewport={"width": 390, "height": 844}, accept_downloads=True)
        errors, outbound = [], []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.on("request", lambda request: outbound.append(request.url) if not request.url.startswith(base) else None)
        page.goto(base)
        assert page.evaluate("document.documentElement.scrollWidth") == 390
        expect(page.get_by_role("heading", name="試行条件のベイズ最適化")).to_be_visible()
        page.locator("#objective").fill("作業時間（分）")
        page.locator("#variables .variable").nth(0).get_by_text("名前・単位").locator("input").fill("供給量")
        page.locator("#variables .variable").nth(0).get_by_text("上限").locator("input").fill("10")
        page.locator("#variables .variable").nth(0).get_by_text("提案の刻み幅（任意）").locator("input").fill("0.5")
        page.get_by_role("button", name="条件を追加").click()
        row = page.locator("#variables .variable").nth(1)
        row.get_by_text("名前・単位").locator("input").fill("種類")
        row.locator("select").select_option("categorical")
        row.get_by_text("選択肢（半角カンマで区切る）").locator("input").fill("A, B")
        page.locator("#save").click()
        expect(page.locator("#feedback")).to_contain_text("探索範囲を保存")
        page.locator("#rules-details summary").click()
        cat_rule = page.locator("#rule-fields .rule-field").nth(1)
        cat_rule.get_by_role("checkbox").check()
        cat_rule.locator("select").select_option("B")
        page.get_by_role("button", name="除外ルールを追加").click()
        expect(page.locator("#rules")).to_contain_text("種類：B")
        page.locator("#compute").click()
        expect(page.locator("#recommendation")).to_contain_text("初期探索")
        assert "B" not in page.locator("#recommendation dl").inner_text()
        assert float(page.locator("#recommendation dl dd").first.inner_text()) % 0.5 == 0
        page.get_by_role("button", name="条件を記録欄に転記").click()
        expect(page.locator("#run-fields select")).to_have_value("A")
        page.locator("#result").fill("6")
        page.locator("#note").fill("実際の測定 1")
        page.locator("#save-run").click()
        expect(page.locator("#run-count")).to_contain_text("1 / 120件")
        # Manual past runs and a skipped run, not a fabricated objective.
        for x, y in [(0, 15), (2, 9), (10, 30)]:
            page.locator("#run-fields input").fill(str(x))
            page.locator("#result").fill(str(y))
            page.locator("#save-run").click()
        page.locator("#run-fields input").fill("4")
        page.locator("#run-status").select_option("skipped")
        expect(page.locator("#result")).to_be_hidden()
        page.locator("#save-run").click()
        expect(page.locator("#history")).to_contain_text("未測定")
        page.locator("#advanced-details summary").click()
        expect(page.locator("#advanced-fields")).to_be_disabled()
        page.locator("#advanced-enabled").check()
        page.locator("#advanced-min").fill("7")
        page.locator("#save").click()
        page.locator("#compute").click()
        expect(page.locator("#recommendation")).to_contain_text("初期探索")
        page.locator("#advanced-min").fill("4")
        page.locator("#advanced-margin").fill("25")
        page.locator("#advanced-density").select_option("quick")
        page.locator("#save").click()
        page.locator("#compute").click()
        expect(page.locator("#recommendation")).to_contain_text("期待改善量")
        expect(page.locator("#recommendation")).to_contain_text("モデル上の標準偏差")
        expect(page.locator("#recommendation")).to_contain_text("異なる条件：4件")
        expect(page.locator("#plot-svg svg .chart-measured")).to_have_count(4)
        expect(page.locator("#plot-svg svg .chart-model")).to_have_count(0)
        scatter = page.locator("#plot-svg .chart-point-action").first
        scatter.focus()
        scatter.press("Enter")
        expect(page.locator("#run-detail")).to_be_visible()
        expect(page.locator("#run-detail-title")).to_have_text("試行 #1")
        expect(page.locator("#run-detail-content")).to_contain_text("実際の測定 1")
        page.keyboard.press("Escape")
        expect(page.locator("#run-detail")).not_to_be_visible()
        expect(scatter).to_be_focused()
        page.locator("#progress-details summary").click()
        expect(page.locator("#plot-progress .progress-summary")).to_contain_text("最良実測 6")
        expect(page.locator("#plot-progress .chart-point-action")).to_have_count(4)
        page.locator("#plot-progress [data-run-index='1']").click()
        expect(page.locator("#run-detail-title")).to_have_text("試行 #1")
        page.once("dialog", lambda dialog: dialog.dismiss())
        page.locator("#run-detail button.secondary").click()
        expect(page.locator("#run-detail")).to_be_visible()
        page.once("dialog", lambda dialog: dialog.accept())
        page.locator("#run-detail button.secondary").click()
        expect(page.locator("#run-detail")).not_to_be_visible()
        expect(page.locator("#run-fields input")).to_have_value("5")
        expect(page.locator("#result")).to_have_value("")
        page.locator("#plot-progress summary").click()
        page.locator("#plot-progress").get_by_role("button", name="#5 詳細", exact=True).click()
        expect(page.locator("#run-detail-content")).to_contain_text("未測定")
        page.locator("#run-detail-close").click()
        page.locator("#plot-mode").select_option("slice")
        expect(page.locator("#plot-svg svg .chart-mean-dot").first).to_be_attached()
        expect(page.locator("#plot-note")).to_contain_text("安全範囲ではありません")
        page.locator("#plot-axis").select_option("1")
        expect(page.locator("#plot-svg svg .chart-mean-dot")).to_have_count(1)
        expect(page.locator("#plot-svg svg .chart-forbidden")).to_have_count(1)
        page.locator("#plot-details summary").click()
        expect(page.locator("#plot-values table")).to_be_visible()
        page.locator("#plot-axis").select_option("0")
        page.locator("#plot-mode").select_option("all")
        page.locator("#overview-details summary").click()
        expect(page.locator("#plot-overview svg")).to_be_visible()
        expect(page.locator("#plot-overview svg circle")).to_have_count(4)
        expect(page.locator("#plot-overview option[value=pca]")).to_be_disabled()
        synthetic = {
            "version": 1, "objective": "架空スコア", "direction": "max", "noise": "low",
            "variables": [{"name": x, "kind": "integer", "min": 0, "max": 10} for x in ("X", "Y", "Z")],
            "rules": [],
            "runs": [{"values": v, "status": "observed", "result": 100-2*(v[0]-7)**2-3*(v[1]-3)**2-(v[2]-8)**2,
                      "note": ""} for v in [[0,0,0],[10,0,10],[0,10,10],[10,10,0],[5,5,5],[7,3,8]]],
        }
        saved = page.evaluate("localStorage.getItem('bayes-koji-project-v1')")
        page.evaluate("(data) => localStorage.setItem('bayes-koji-project-v1', data)", json.dumps(synthetic))
        page.reload()
        page.locator("#overview-details summary").click()
        page.locator("#plot-overview select").first.select_option("pca")
        expect(page.locator("#plot-overview")).to_contain_text("条件のばらつき")
        expect(page.locator("#plot-overview svg circle")).to_have_count(6)
        page.locator("#plot-overview svg circle").last.focus()
        expect(page.locator(".bo-overview-detail")).to_contain_text("100")
        page.evaluate("(data) => localStorage.setItem('bayes-koji-project-v1', data)", saved)
        page.reload()
        with page.expect_download() as download_info:
            page.locator("#export").click()
        downloaded = download_info.value
        assert downloaded.suggested_filename.endswith(".json")
        backup = Path(downloaded.path()).read_bytes()
        data = json.loads(backup)
        assert len(data["runs"]) == 5 and data["runs"][-1]["result"] is None
        assert data["advanced"] == {"enabled": True, "minDistinct": 4, "improvementPct": 25, "density": "quick"}
        page.reload()
        expect(page.locator("#run-count")).to_contain_text("5 / 120件")
        expect(page.locator("#advanced-enabled")).to_be_checked()
        expect(page.locator("#advanced-margin")).to_have_value("25")
        page.locator("#advanced-enabled").uncheck()
        page.locator("#save").click()
        expect(page.locator("#advanced-fields")).to_be_disabled()
        page.locator("#advanced-enabled").check()
        expect(page.locator("#advanced-margin")).to_have_value("25")
        page.locator("#advanced-defaults").click()
        expect(page.locator("#advanced-margin")).to_have_value("1.5")
        page.locator("#noise").select_option("high")
        expect(page.locator("#setup-pending")).to_contain_text("まだ保存されていません")
        expect(page.locator("#compute")).to_be_disabled()
        page.once("dialog", lambda dialog: dialog.dismiss())
        page.locator("#history button.danger").first.click()
        expect(page.locator("#noise")).to_have_value("high")
        page.locator("#save").click()
        expect(page.locator("#compute")).to_be_enabled()
        page.locator("#import-file").set_input_files({"name": "bad.json", "mimeType": "application/json", "buffer": b'{"version":99}'})
        expect(page.locator("#feedback")).to_contain_text("読み込めません")
        expect(page.locator("#run-count")).to_contain_text("5 / 120件")
        page.once("dialog", lambda dialog: dialog.dismiss())
        page.locator("#example").click()
        expect(page.locator("#run-count")).to_contain_text("5 / 120件")
        page.once("dialog", lambda dialog: dialog.accept())
        page.locator("#example").click()
        expect(page.locator("#run-count")).to_contain_text("4 / 120件")
        page.once("dialog", lambda dialog: dialog.accept())
        page.locator("#import-file").set_input_files({"name": "backup.json", "mimeType": "application/json", "buffer": backup})
        expect(page.locator("#feedback")).to_contain_text("バックアップを読み込み")
        expect(page.locator("#objective")).to_have_value("作業時間（分）")
        expect(page.locator("#advanced-margin")).to_have_value("25")
        expect(page.locator("#run-count")).to_contain_text("5 / 120件")
        assert page.evaluate("document.documentElement.scrollWidth") == 390
        assert not errors, errors
        assert not outbound, outbound
        page.once("dialog", lambda dialog: dialog.accept())
        page.locator("#reset").click()
        expect(page.locator("#plot-point-hint")).to_be_hidden()
        browser.close()
finally:
    server.shutdown()
print("PASS: Chromium mobile project-subpath, manual setup, rule, past runs, skip, GP, JSON/reload, replacement confirmation, no outbound requests")
