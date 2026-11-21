// ===== ZTools KeePass Plugin - KeeWeb Bundle Wrapper =====
// This wrapper initializes KeeWeb with ZTools-specific adaptations

// ZTools API integration
if (window.ztools && typeof window.ztools.onPluginEnter === 'function') {
  window.ztools.onPluginEnter(function(param) {
    // KeeWeb is already initialized via bundle
    // We can use window.kw API to interact with KeeWeb
    
    console.log('KeeWeb plugin entered', param);
    
    // Optional: Pre-fill database if payload provided
    if (param && param.payload) {
      // Could trigger KeeWeb to open a file via kw API
      console.log('Payload received:', param.payload);
    }
    
    // Set subinput for search/quick actions
    window.ztools.setSubInput(
      (text) => {
        // Forward to KeeWeb search if available
        if (window.kw && window.kw.search) {
          window.kw.search(text);
        }
        console.log('Subinput:', text);
      },
      '搜索条目...'
    );
  });
}

// Initialize KeeWeb if not already done (fallback for non-ZTools environments)
// KeeWeb auto-initializes when bundle loads, but we ensure it's ready
document.addEventListener('DOMContentLoaded', function() {
  // KeeWeb exposes window.kw after initialization
  if (window.kw) {
    console.log('KeeWeb ready');
    
    // Optional: Apply ZTools theme colors
    // window.kw.theme?.setTheme('dark'); // or 'light'
  }
});

// Error handling
window.addEventListener('error', function(e) {
  console.error('KeeWeb plugin error:', e.error);
});

// Unhandled rejection handler
window.addEventListener('unhandledrejection', function(e) {
  console.error('Unhandled rejection:', e.reason);
});