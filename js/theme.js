/* Applies the saved light or dark theme before the page is drawn. */
try {
  var savedTheme = localStorage.getItem('mi-theme');
  if (savedTheme === 'light' || savedTheme === 'dark') document.documentElement.setAttribute('data-theme', savedTheme);
} catch (e) { /* storage is off: follow the system */ }
