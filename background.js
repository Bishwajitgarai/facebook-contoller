chrome.commands.onCommand.addListener((command) => {
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    if (!tabs[0]) return;
    const tabId = tabs[0].id;
    
    if (command === "start_unfollowing") {
      chrome.storage.local.set({ isRunning: true });
      chrome.tabs.sendMessage(tabId, { action: "start" });
    } else if (command === "stop_unfollowing") {
      chrome.storage.local.set({ isRunning: false });
      chrome.tabs.sendMessage(tabId, { action: "stop" });
    }
  });
});
