import { execPortableFile } from "@bb/process-utils";
import { expect, it, vi } from "vitest";
import { readAntigravityUsage } from "./antigravity-usage.js";

vi.mock("@bb/process-utils", () => ({ execPortableFile: vi.fn() }));

const weekly = { name: "Standard", window: "weekly", remaining_fraction: 0.5 };
const active = { name: "Text", buckets: [weekly] };
const ordinary = { label: "Text: Standard", kind: "weekly", usedPercent: 50 };
const extra = { name: "Additional", window: "weekly" };
const variants = [
  { caseName: "baseline", group: null, expected: [ordinary] },
  {
    caseName: "disabled",
    group: { name: "Extra", buckets: [{ ...extra, disabled: true }] },
    expected: [ordinary],
  },
  {
    caseName: "disabled with a fraction",
    group: {
      name: "Extra",
      buckets: [{ ...extra, disabled: true, remaining_fraction: 1 }],
    },
    expected: [ordinary],
  },
  {
    caseName: "amount only",
    group: { name: "Extra", buckets: [{ ...extra, remaining_amount: 23 }] },
    expected: [ordinary],
  },
  {
    caseName: "no window title",
    group: {
      name: "Extra",
      buckets: [{ name: "Additional", remaining_fraction: 0.25 }],
    },
    expected: [
      ordinary,
      { label: "Extra: Additional", kind: "custom", usedPercent: 75 },
    ],
  },
  {
    caseName: "empty group",
    group: { name: "Extra", buckets: [] },
    expected: [ordinary],
  },
];

it.each(variants)(
  "preserves active quota with $caseName",
  async ({ group, expected }) => {
    vi.mocked(execPortableFile).mockResolvedValueOnce({
      stderr: "",
      stdout: JSON.stringify({
        status: "SUCCESS",
        command: {
          name: "usage",
          data: { groups: group === null ? [active] : [active, group] },
        },
      }),
    });
    const result = await readAntigravityUsage({
      command: "agy-fixture",
      env: {},
    });
    expect(execPortableFile).toHaveBeenLastCalledWith(
      "agy-fixture",
      ["usage", "--json"],
      expect.anything(),
    );
    expect(result, JSON.stringify(result)).toMatchObject({
      supported: true,
      usage: { status: "ok", windows: expected },
    });
  },
);
