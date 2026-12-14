import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const css = readFileSync(
  new URL("../src/public/css/ui-v2.css", import.meta.url),
  "utf8"
);

function declaration(source, name) {
  const expression = new RegExp(
    `${name}\\s*:\\s*(#[0-9a-fA-F]{3,6})\\s*;`
  );

  const match = source.match(expression);
  assert.ok(match, `Déclaration ${name} introuvable`);

  return match[1];
}

function rule(selector) {
  const match = css.match(selector);
  assert.ok(match, "Règle CSS introuvable");

  return match[1];
}

function luminance(color) {
  let hex = color.slice(1);

  if (hex.length === 3) {
    hex = [...hex].map(char => char + char).join("");
  }

  const channels = [0, 2, 4].map(index => {
    const value = Number.parseInt(
      hex.slice(index, index + 2),
      16
    ) / 255;

    return value <= 0.04045
      ? value / 12.92
      : ((value + 0.055) / 1.055) ** 2.4;
  });

  return (
    channels[0] * 0.2126 +
    channels[1] * 0.7152 +
    channels[2] * 0.0722
  );
}

function contrast(foreground, background) {
  const values = [
    luminance(foreground),
    luminance(background),
  ].sort((a, b) => b - a);

  return (values[0] + 0.05) / (values[1] + 0.05);
}

test("UI V2 : les textes secondaires respectent WCAG AA", () => {
  const header = rule(
    /\.helpjs-v2 th\s*\{([^}]*)\}/
  );

  const lowPriority = rule(
    /\.helpjs-v2 \[data-priority="BASSE"\]\s*\{([^}]*)\}/
  );

  const cases = [
    {
      name: "Textes secondaires",
      foreground: declaration(css, "--ui-muted"),
      background: declaration(css, "--ui-bg"),
    },
    {
      name: "En-têtes de tableaux",
      foreground: declaration(header, "color"),
      background: declaration(header, "background"),
    },
    {
      name: "Badges de priorité basse",
      foreground: declaration(lowPriority, "color"),
      background: declaration(lowPriority, "background"),
    },
  ];

  for (const item of cases) {
    const ratio = contrast(item.foreground, item.background);

    assert.ok(
      ratio >= 4.5,
      `${item.name} : ${ratio.toFixed(2)}:1, minimum 4.5:1`
    );
  }
});
