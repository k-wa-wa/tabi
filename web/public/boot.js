// 画面の部品を読み込めないと何も描かれないので、待っているのか失敗したのかをここで見せる。
// 古いブラウザでも動くよう、モジュールにせず古い書き方にする。描画が始まると #boot は消える。
(function () {
  function say(text, failed) {
    var boot = document.getElementById("boot");
    if (!boot) return;
    boot.querySelector("p").textContent = text;
    if (failed) boot.querySelector(".nui-spinner").style.display = "none";
    var again = boot.querySelector("a");
    again.hidden = false;
    again.onclick = function () { location.reload(); return false; };
  }
  window.addEventListener("error", function (e) {
    say(e.message ? "画面を開けませんでした（" + e.message + "）" : "画面の一部を読み込めませんでした。通信を確かめてください。", true);
  }, true);
  window.addEventListener("unhandledrejection", function (e) { say("画面を開けませんでした（" + e.reason + "）", true); });
  setTimeout(function () { say("時間がかかっています。通信を確かめてください。"); }, 8000);
})();
