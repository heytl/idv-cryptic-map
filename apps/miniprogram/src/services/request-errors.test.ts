import { expect, it } from "vitest";
import { requestErrorMessage } from "./request-errors";

it("explains domain rejection separately from timeout and network failure", () => {
  expect(requestErrorMessage("request:fail url not in domain list")).toContain("网络或微信环境限制");
  expect(requestErrorMessage("request:fail timeout")).toContain("超时");
  expect(requestErrorMessage("request:fail connection reset")).toContain("检查网络");
});
