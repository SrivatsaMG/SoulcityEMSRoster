try {
  for (let index = localStorage.length - 1; index >= 0; index -= 1) {
    const key = localStorage.key(index);
    if (key === "supabase.auth.token" || /^sb-.+-auth-token$/.test(key || "")) {
      localStorage.removeItem(key);
    }
  }
  sessionStorage.removeItem("soulcity_discord_provider_token");
} catch (error) {
  console.warn("Could not clear previous browser authentication data.", error);
}
