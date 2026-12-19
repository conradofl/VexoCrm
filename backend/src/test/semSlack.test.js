// O Slack não existe mais na GD nem na Vexo (Conrado, 19/12/2026: "nao existe mais slack ... Pode excluir isso. de vez").
// Este teste impede que ele volte pelo código, pelas rotas ou pela fala da Wandinha.
// Fica de fora só o que é histórico do banco: migrations e a checagem de migration em migrate.js.
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REPO = path.resolve(SRC, "../..");

function arquivos(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === "test" || e.name === "node_modules") continue;
      out.push(...arquivos(p));
    } else if (/\.(m?js|md)$/.test(e.name)) {
      out.push(p);
    }
  }
  return out;
}

describe("sem Slack", () => {
  it("nenhum arquivo do backend chama o Slack nem lê env SLACK_*", () => {
    const achados = [];
    for (const p of arquivos(SRC)) {
      const rel = path.relative(SRC, p);
      if (rel === "migrate.js") continue;
      const s = fs.readFileSync(p, "utf8");
      if (/slack\.com|process\.env\.SLACK_|SLACK_BOT_TOKEN|SLACK_SIGNING_SECRET|SLACK_WEBHOOK_URL/i.test(s)) achados.push(rel);
    }
    expect(achados).toEqual([]);
  });

  it("os módulos do espelho e do relatório Trello→Slack foram apagados", () => {
    for (const rel of [
      "geracaoDigital/slackMirrorIn.js",
      "geracaoDigital/slackMirrorOut.js",
      "geracaoDigital/slackQueue.js",
      "geracaoDigital/slackWorker.js",
      "services/trelloSlackReporter.js",
      "services/trelloSlackScheduler.js",
      "scripts/setup-slack-channels.mjs",
      "scripts/trello-slack-daily-reporter.mjs",
    ]) {
      expect(fs.existsSync(path.join(SRC, rel)), rel).toBe(false);
    }
  });

  it("as rotas do Slack não existem mais", () => {
    const rotas = fs.readFileSync(path.join(SRC, "domains/geracaoDigitalRoutes.js"), "utf8");
    expect(rotas).not.toMatch(/\/webhooks\/slack\/events|\/api\/geracao-digital\/slack-users|\/webhooks\/evolution\/gd|\/webhooks\/gd\/briefing/);
  });

  it("a Wandinha não fala de Slack (motor e as duas cópias do prompt)", () => {
    for (const p of [
      path.join(SRC, "domains/goclaw/heloisaEngine.js"),
      path.join(SRC, "domains/goclaw/prompts/wandinha_executiva.md"),
      path.join(REPO, "goclaw/prompts/wandinha_executiva.md"),
    ]) {
      expect(fs.readFileSync(p, "utf8"), p).not.toMatch(/slack/i);
    }
  });
});
