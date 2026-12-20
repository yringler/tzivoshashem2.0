// Page views for stats.torahlearningtools.com (Counterscale, deployed from the torahlearningtools repo's apps/stats):
// no cookies, nothing personal. The site ID is the host. Does nothing on other hosts (local, previews) or inside the
// Android and family apps. The same snippet is on every torahlearningtools.com site; keep them alike.
(function () {
  function load() {
    var h = location.hostname.replace(/^www\./, "");
    if (!/(^|\.)(torahlearningtools|shaarhayichudresources)\.com$/.test(h)) return;
    if ("TLTFamily" in window || /TorahLearningTools(Android|Family)\//.test(navigator.userAgent)) return;
    var s = document.createElement("script");
    s.id = "counterscale-script";
    s.src = "https://stats.torahlearningtools.com/tracker.js";
    s.setAttribute("data-site-id", h);
    document.head.appendChild(s);
  }
  if (document.readyState === "complete") load();
  else addEventListener("load", load);
})();
