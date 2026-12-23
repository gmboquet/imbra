// Use the same local chat for a fresh visit, a tab click and keyboard navigation.
const tab = document.getElementById("tab-messenger");
const chatPath = "/verified/";
// The Research client clears its launch fragment after opening a view.
// Leave reloads and history traversal there so they can restore their view.
const freshVisit = !location.hash && !location.search &&
  performance.getEntriesByType("navigation")[0]?.type === "navigate";
if (freshVisit || location.hash === "#messenger" || location.hash === "#chat") {
  location.replace(chatPath);
} else if (tab) {
  const label = tab.querySelector(".nav-label");
  if (label) {
    label.removeAttribute("data-i18n");
    label.textContent = "Verified chat";
  }
  tab.addEventListener("click", event => {
    event.preventDefault();
    event.stopImmediatePropagation();
    location.assign(chatPath);
  }, true);
  // The app activates adjacent tabs directly on arrow keys, without a click.
  window.addEventListener("keydown", event => {
    if (/^(ArrowUp|ArrowDown|ArrowLeft|ArrowRight|Home|End)$/.test(event.key) &&
        event.target.matches?.("[data-view-target]") && event.defaultPrevented &&
        document.activeElement === tab && tab.getAttribute("aria-selected") === "true") {
      location.assign(chatPath);
    }
  });
}
