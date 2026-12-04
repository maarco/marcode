// Browser tests run without the app stylesheet, so the floating pill nav spills out of its rail,
// covers the page and swallows upstream tests' clicks, and its Diff, Terminal and Files buttons
// duplicate names those tests look up. Upstream tests know nothing of the pill, so it is hidden;
// a test that exercises the pill removes this style first.
const PILL_HIDE_STYLE_ID = "marcode-browser-test-hide-pill";

if (!document.getElementById(PILL_HIDE_STYLE_ID)) {
  const style = document.createElement("style");
  style.id = PILL_HIDE_STYLE_ID;
  style.textContent = "[data-pill-nav] { display: none !important; }";
  document.head.append(style);
}
