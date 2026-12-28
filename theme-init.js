// Apply cached theme synchronously before popup.css paints to prevent dark-to-light flash
try {
  const savedTheme = localStorage.getItem("fluxTheme");
  if (savedTheme === "light" || savedTheme === "dark") {
    document.documentElement.setAttribute("data-theme", savedTheme);
  }
} catch {
  // Ignore storage access errors in restricted contexts
}
