import { ApiError, registerMock } from "../../api/client";
import { users } from "../../components/mock-data";
import { useAuthStore } from "../../shell/auth-store";

// Mock mode: any seeded email logs in with any non-empty password.
registerMock("POST", "/auth/login", ({ body }) => {
  const { email, password } = body as { email: string; password: string };
  const user = users.find((candidate) => candidate.email === email.toLowerCase());
  if (!user || !password) throw new ApiError(401, "Wrong email or password");
  return { access_token: `mock-token-${user.role}`, token_type: "bearer", user };
});
registerMock("GET", "/auth/me", () => useAuthStore.getState().user ?? users[1]);
registerMock("GET", "/health", () => ({ status: "ok" }));
