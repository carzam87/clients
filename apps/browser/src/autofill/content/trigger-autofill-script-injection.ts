(function () {
  chrome.runtime.sendMessage({ command: "triggerAutofillScriptInjection" }, () => {
    // The content script can outlive a manual extension reload. Reading the
    // error acknowledges that there is no background receiver in that brief
    // transition instead of letting Chrome report an unhandled rejection.
    void chrome.runtime.lastError;
  });
})();
