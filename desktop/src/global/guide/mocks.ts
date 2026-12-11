import { registerMock } from "../../api/client";

registerMock("GET", "/guide/problems", () => []);
registerMock("GET", "/orders/:orderId/guide", () => null);
registerMock("GET", "/machines/:ref/guide", () => null);
