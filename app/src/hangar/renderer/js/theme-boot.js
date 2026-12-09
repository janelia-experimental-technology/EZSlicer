// Runs before first paint so the window never flashes the wrong theme. The main process
// passes the saved theme in the URL (?theme=dark|light&dark=midnight|graphite|slate).
(function () {
  var q = new URLSearchParams(location.search);
  var theme = q.get('theme');
  var dark = q.get('dark');
  if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme;
  if (dark === 'midnight' || dark === 'graphite' || dark === 'slate') document.documentElement.dataset.dark = dark;
})();
