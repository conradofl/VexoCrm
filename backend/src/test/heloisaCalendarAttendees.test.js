import { describe, it, expect, vi, beforeEach } from "vitest";
import { executarAgendarCompromisso } from "../domains/goclaw/heloisaEngine.js";
import { avisosDaReuniao, createBriefingCalendarEvent, salaMeetReal } from "../services/gdCalendarService.js";

describe("Google Calendar & Participantes Extras da Heloísa", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("respeita participante exclusivo ('apenas o conradofl@gmail.com') sem forçar outros e-mails", async () => {
    const mockPool = {
      query: vi.fn().mockImplementation(async (sql, params) => {
        if (sql.includes("public.heloisa_agendas")) {
          return {
            rows: [
              { nome: "Conrado Finzi", email: "conradofinzi@gmail.com", telefone: "5534997817660", notificar_whatsapp: true },
              { nome: "Caio Almeida", email: "caioalmeidamrk@gmail.com", telefone: "5534997719779", notificar_whatsapp: true },
            ],
          };
        }
        if (sql.includes("INSERT INTO public.events")) {
          return { rows: [{ id: "evt-123", name: "Alinhamento Estratégico", date: "2026-11-20T14:00:00-03:00" }] };
        }
        return { rows: [] };
      }),
    };

    const res = await executarAgendarCompromisso(
      {
        titulo: "Alinhamento com Moacir",
        data_hora: "2026-11-20 14:00",
        participantes_extras: "apenas o conradofl@gmail.com",
      },
      mockPool,
      "instancia-teste"
    );

    expect(res).toBeDefined();
    expect(res.sucesso).toBe(true);

    // Na chamada do Google Calendar, deve conter estritamente conradofl@gmail.com
    expect(res.attendees).toBeDefined();
    expect(res.attendees).toContain("conradofl@gmail.com");
    expect(res.attendees).not.toContain("caioalmeidamrk@gmail.com");
  });

  it("createBriefingCalendarEvent: sem acesso a nenhuma agenda de gente, NÃO grava na do robô e devolve falha", async () => {
    const urls = [];
    vi.stubGlobal("fetch", vi.fn(async (url) => {
      urls.push(String(url));
      if (String(url).includes("/calendars/primary/")) return new Response(JSON.stringify({ id: "x" }), { status: 200 });
      return new Response("{}", { status: 404 });
    }));
    const event = await createBriefingCalendarEvent({
      clienteId: "gd-teste", clienteNome: "Cliente Teste", slotStart: "2026-11-20T17:00:00Z", slotEnd: "2026-11-20T18:00:00Z",
      attendees: ["conradofl@gmail.com"], strictAttendees: true, accessToken: "mock-google-token",
    });
    expect(event).toMatchObject({ success: false, eventId: null, meetUrl: null });
    expect(event.calendarError).toContain("Google Calendar não sincronizado");
    expect(urls.some((u) => u.includes("/calendars/primary/"))).toBe(false);
  });

  it("convite recusado (403): ainda pede a sala sem convidados, e usa só o link que o Google devolver", async () => {
    const corpos = [];
    vi.stubGlobal("fetch", vi.fn(async (_u, init) => {
      const c = JSON.parse(init.body); corpos.push(c);
      if (c.attendees) return new Response("{}", { status: 403 });
      return new Response(JSON.stringify({ id: "e1", hangoutLink: "https://meet.google.com/abc-defg-hij" }), { status: 200 });
    }));
    const event = await createBriefingCalendarEvent({ clienteId: "c", slotStart: "2026-11-20T17:00:00Z", slotEnd: "2026-11-20T18:00:00Z", accessToken: "t" });
    expect(event).toMatchObject({ meetUrl: "https://meet.google.com/abc-defg-hij", convitesEnviados: false, isMock: false });
    expect(corpos[1].conferenceData).toBeDefined();
  });

  it("sala: só o formato real do Google passa", () => {
    expect(salaMeetReal("https://meet.google.com/abc-defg-hij")).toBeTruthy();
    for (const falso of ["https://meet.google.com/vexo-gddiretori", "https://meet.google.com/a05-3081-6cz", "", null]) expect(salaMeetReal(falso)).toBeNull();
    expect(avisosDaReuniao({ meetUrl: "https://meet.google.com/a05-3081-6cz" }).cliente).not.toContain("http");
    expect(avisosDaReuniao({ meetUrl: null }).equipe).toContain("FALTA A SALA");
  });

  it("quando a sincronização real com o Google Calendar falha, não mascara o erro e retorna calendarError", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async () => {
        return new Response(JSON.stringify({ error: { message: "Calendar permission denied", code: 403 } }), {
          status: 403,
          headers: { "Content-Type": "application/json" },
        });
      })
    );

    const event = await createBriefingCalendarEvent({
      clienteId: "gd-teste",
      clienteNome: "Cliente Teste",
      slotStart: "2026-11-20T17:00:00Z",
      slotEnd: "2026-11-20T18:00:00Z",
      attendees: ["conradofl@gmail.com"],
      accessToken: "mock-google-token",
    });

    expect(event.success).toBe(false);
    expect(event.meetUrl).toBeNull();
    expect(event.calendarError).toBeDefined();
    expect(event.calendarError).toContain("Google Calendar não sincronizado");
  });
});
