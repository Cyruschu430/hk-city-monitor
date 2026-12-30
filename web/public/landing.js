/* landing.js — Progressive enhancement for /, /modes/<id>/, /sources/, /about/.
   Core content is plain static HTML and works with JavaScript disabled. */
(function () {
  var KEY = "hkcm.lang";
  var root = document.documentElement;
  var buttons = document.querySelectorAll("[data-set-lang]");

  function applyLang(next, persist) {
    if (next !== "en" && next !== "tc") return;
    root.dataset.lang = next;
    root.lang = next === "tc" ? "zh-HK" : "en";
    for (var i = 0; i < buttons.length; i++) {
      var b = buttons[i];
      b.setAttribute("aria-pressed", String(b.getAttribute("data-set-lang") === next));
    }
    if (persist) {
      try { localStorage.setItem(KEY, next); } catch (e) {}
    }
  }

  var initial = "en";
  try {
    var qp = new URLSearchParams(location.search).get("lang");
    var saved = localStorage.getItem(KEY);
    if (qp === "tc" || qp === "en") initial = qp;
    else if (saved === "tc" || saved === "en") initial = saved;
    else if ((navigator.language || "").toLowerCase().indexOf("zh") === 0) initial = "tc";
  } catch (e) {}

  applyLang(initial, false);

  for (var i = 0; i < buttons.length; i++) {
    buttons[i].addEventListener("click", function (ev) {
      var target = ev.currentTarget;
      if (target) applyLang(target.getAttribute("data-set-lang"), true);
    });
  }

  // Optional publisher + keyword filter on /sources/
  var qInput = document.getElementById("srcSearch");
  var pubSel = document.getElementById("pubFilter");
  var countEl = document.getElementById("srcVisibleCount");
  if (qInput && pubSel) {
    var groups = document.querySelectorAll(".pub-group");
    var filterSources = function () {
      var q = (qInput.value || "").trim().toLowerCase();
      var pub = pubSel.value || "";
      var visible = 0;
      for (var g = 0; g < groups.length; g++) {
        var grp = groups[g];
        var gPub = grp.getAttribute("data-publisher") || "";
        var rows = grp.querySelectorAll("tbody tr");
        var gShown = 0;
        for (var r = 0; r < rows.length; r++) {
          var row = rows[r];
          var okPub = !pub || gPub === pub;
          var okQ = !q || (row.textContent || "").toLowerCase().indexOf(q) !== -1;
          var show = okPub && okQ;
          row.hidden = !show;
          if (show) {
            gShown++;
            visible++;
          }
        }
        grp.hidden = gShown === 0;
      }
      if (countEl) countEl.textContent = String(visible);
    };
    qInput.addEventListener("input", filterSources);
    pubSel.addEventListener("change", filterSources);
  }
})();
