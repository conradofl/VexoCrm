import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/use-toast";
import { useCriarGruposWhatsapp, useLigarGrupoExistente, usePreviaGrupos, type GrupoDaPrevia, type GrupoLigado } from "@/hooks/useGdClientes";

const telefone = (t: string | null) => {
  const m = /^55(\d{2})(\d{4,5})(\d{4})$/.exec(t || "");
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : t || "sem telefone";
};

type Tipo = "interno" | "cliente";

function Pessoas({ grupo, rotulo, marcadas, aoMudar, travado }: { grupo: GrupoDaPrevia; rotulo: string; marcadas: string[]; aoMudar: (t: string[]) => void; travado: boolean }) {
  return (
    <fieldset className="space-y-1">
      <legend className="text-xs font-semibold mb-1">Quem entra</legend>
      <div className="grid gap-1 sm:grid-cols-2">
        {grupo.pessoas.map((p) => (
          <label key={p.telefone} className="flex items-start gap-2 text-sm py-0.5">
            <input
              type="checkbox"
              className="mt-1 h-4 w-4 shrink-0"
              disabled={travado}
              checked={marcadas.includes(p.telefone)}
              aria-label={`${p.nome} no ${rotulo}`}
              onChange={(e) => aoMudar(e.target.checked ? [...marcadas, p.telefone] : marcadas.filter((t) => t !== p.telefone))}
            />
            <span className="min-w-0">{p.nome} <span className="text-xs text-muted-foreground">{p.funcao}</span></span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** Grupo criado à mão (ex.: pelo Caio): cola o link, confere o grupo e liga à ficha. Não envia nada. */
function LigarExistente({ clienteId, grupo, rotulo, podeLigar, aoLigar }: { clienteId: string; grupo: Tipo; rotulo: string; podeLigar: boolean; aoLigar: () => void }) {
  const ligar = useLigarGrupoExistente();
  const [aberto, setAberto] = useState(false);
  const [link, setLink] = useState("");
  const [achado, setAchado] = useState<GrupoLigado | null>(null);
  const [erro, setErro] = useState("");
  if (!podeLigar) return null;
  if (!aberto) {
    return <button type="button" className="text-sm underline text-muted-foreground" onClick={() => setAberto(true)}>Já criou o {rotulo} à mão? Ligar pelo link</button>;
  }
  const pedir = async (confirmado: boolean) => {
    setErro("");
    try {
      const r = await ligar.mutateAsync({ clienteId, pedido: { grupo, link, confirmado } });
      if (r.status === "previa") { setAchado(r.grupo); return; }
      toast({ title: r.status === "already_linked" ? "Este grupo já estava ligado" : "Grupo ligado à ficha", description: [...r.avisos, ...r.a_mao].join(" ") || undefined, duration: 30_000 });
      aoLigar();
    } catch (err) {
      setAchado(null);
      setErro(err instanceof Error ? err.message : String(err));
    }
  };
  return (
    <div className="space-y-2 rounded-md border border-dashed p-2">
      <label className="block space-y-1">
        <span className="text-xs font-semibold">Link de convite do {rotulo}</span>
        <Input aria-label={`Link de convite do ${rotulo}`} value={link} placeholder="https://chat.whatsapp.com/…" className="text-base sm:text-sm"
          disabled={ligar.isPending} onChange={(e) => { setLink(e.target.value); setAchado(null); }} />
      </label>
      <p className="text-xs text-muted-foreground">A Wandinha precisa estar no grupo. Nada é enviado.</p>
      {achado && (
        <p className="text-sm">
          Grupo achado: <strong className="break-words">{achado.nome}</strong>{achado.pessoas ? `, ${achado.pessoas} pessoas` : ""}. A Wandinha está nele.
          {!achado.nome_confere && <span className="block text-amber-700 dark:text-amber-300">O nome não segue o padrão ({achado.nome_esperado}). Confira se é o grupo certo.</span>}
        </p>
      )}
      {erro && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{erro}</p>}
      <div className="flex flex-wrap gap-2">
        {!achado
          ? <Button size="sm" variant="outline" disabled={ligar.isPending || !link.trim()} onClick={() => pedir(false)}>{ligar.isPending ? "Conferindo…" : "Conferir o link"}</Button>
          : <Button size="sm" className="bg-emerald-600 hover:bg-emerald-700 text-white" disabled={ligar.isPending} onClick={() => pedir(true)}>{ligar.isPending ? "Ligando…" : "Ligar este grupo à ficha"}</Button>}
        <Button size="sm" variant="ghost" disabled={ligar.isPending} onClick={() => { setAberto(false); setAchado(null); setErro(""); }}>Cancelar</Button>
      </div>
    </div>
  );
}

/**
 * Confirmação antes de criar os grupos de WhatsApp do cliente. É o único caminho da tela que fala com o cliente:
 * mostra grupos, pessoas, textos e número, e só o Caio ou o Conrado conseguem criar (quem decide é o servidor).
 */
export function CriarGruposDialog({ clienteId, depoisDoContrato = false, onFechar }: { clienteId: string; depoisDoContrato?: boolean; onFechar: () => void }) {
  const { data: previa, isLoading, error, refetch } = usePreviaGrupos(clienteId);
  const criar = useCriarGruposWhatsapp();
  const enviando = useRef(false);
  const [grupos, setGrupos] = useState<Tipo[]>([]);
  const [pessoas, setPessoas] = useState<Record<Tipo, string[]>>({ interno: [], cliente: [] });
  const [textos, setTextos] = useState({ interno: "", boas_vindas: "", horarios: "" });
  const [pasta, setPasta] = useState(false);
  const [erro, setErro] = useState("");

  // Preenche uma vez. Conferir o chip de novo não pode apagar o texto que a pessoa já editou.
  const preenchido = useRef(false);
  useEffect(() => {
    if (!previa || preenchido.current) return;
    preenchido.current = true;
    const sugeridas = (g: Tipo) => previa.grupos[g].pessoas.filter((p) => p.sugerida).map((p) => p.telefone);
    setGrupos((["interno", "cliente"] as Tipo[]).filter((g) => !previa.grupos[g].ja_existe && !(g === "cliente" && previa.segurado)));
    setPessoas({ interno: sugeridas("interno"), cliente: sugeridas("cliente") });
    setTextos(previa.textos);
  }, [previa]);

  const travado = criar.isPending || !previa?.pode_criar;
  const impedimento = !previa
    ? ""
    : !previa.pode_criar
      ? "Só o Caio ou o Conrado podem criar os grupos. Peça a um deles para abrir a ficha deste cliente."
      : !previa.chip_conectado
        ? "O WhatsApp da Wandinha está desconectado. Reconecte em Conexões e confira de novo."
        : grupos.includes("cliente") && !previa.cliente.telefone_ok
          ? "O telefone do cliente está vazio ou errado. Corrija na ficha."
          : "";

  const confirmar = async () => {
    if (!previa || enviando.current) return;
    enviando.current = true;
    setErro("");
    try {
      const r = await criar.mutateAsync({
        clienteId,
        pedido: {
          confirmado: true, grupos, pessoas_interno: pessoas.interno, pessoas_cliente: pessoas.cliente,
          cliente_telefone: previa.cliente.telefone, textos, criar_pasta: pasta,
        },
      });
      const aMao = r.a_mao || [];
      toast({
        title: r.status === "already_created" ? "Os grupos já existiam" : r.avisos.length ? "Grupos criados, com avisos" : "Grupos criados",
        description: [...r.avisos, ...(aMao.length ? ["Falta fazer à mão:", ...aMao] : [])].join(" ") || undefined,
        duration: r.avisos.length || aMao.length ? 60_000 : undefined,
      });
      onFechar();
    } catch (err) {
      setErro(err instanceof Error ? err.message : String(err));
      refetch();
    } finally {
      enviando.current = false;
    }
  };

  const cartao = (g: Tipo) => {
    if (!previa) return null;
    const info = previa.grupos[g];
    const rotulo = g === "interno" ? "grupo interno" : "grupo do cliente";
    const segurado = g === "cliente" && previa.segurado;
    const ligado = grupos.includes(g);
    return (
      <section aria-label={rotulo} className="rounded-lg border p-3 space-y-3">
        <label className="flex items-start gap-2 font-medium">
          <input type="checkbox" className="mt-1 h-4 w-4 shrink-0" checked={ligado} disabled={travado || info.ja_existe || segurado} aria-label={`Criar o ${rotulo}`}
            onChange={(e) => setGrupos(e.target.checked ? [...grupos, g] : grupos.filter((x) => x !== g))} />
          <span className="min-w-0 break-words">{info.nome}</span>
        </label>
        {info.ja_existe && <p className="text-sm text-emerald-700 dark:text-emerald-400">Já foi criado.</p>}
        {segurado && <p className="text-sm text-amber-700 dark:text-amber-300">Segurado até a aprovação dos textos.</p>}
        {!info.ja_existe && !ligado && (
          <LigarExistente clienteId={clienteId} grupo={g} rotulo={rotulo} podeLigar={Boolean(previa.pode_criar)} aoLigar={() => refetch()} />
        )}
        {ligado && (
          <>
            {g === "cliente" && (
              <p className="text-sm">Cliente que entra: <strong>{previa.cliente.aprovador_nome || previa.cliente.nome}, {telefone(previa.cliente.telefone)}</strong></p>
            )}
            <Pessoas grupo={info} rotulo={rotulo} marcadas={pessoas[g]} aoMudar={(t) => setPessoas({ ...pessoas, [g]: t })} travado={travado} />
            {(g === "interno" ? [["interno", "Mensagem para a equipe", ""]] : [["boas_vindas", "Mensagem de boas-vindas", ""], ["horarios", "Mensagem com horários do briefing (opcional)", "Deixe vazio para combinar depois. Só escreva horários conferidos na agenda."]]).map(([campo, titulo, dica]) => (
              <label key={campo} className="block space-y-1">
                <span className="text-xs font-semibold">{titulo}</span>
                <Textarea aria-label={titulo} value={textos[campo as keyof typeof textos]} placeholder={dica} disabled={travado} maxLength={3000} rows={campo === "horarios" ? 3 : 8}
                  className="text-base sm:text-sm" onChange={(e) => setTextos({ ...textos, [campo]: e.target.value })} />
              </label>
            ))}
          </>
        )}
      </section>
    );
  };

  return (
    <Dialog open onOpenChange={(aberto) => { if (!aberto && !criar.isPending) onFechar(); }}>
      <DialogContent className="flex max-h-[92dvh] w-[calc(100vw-1rem)] max-w-2xl flex-col gap-3 p-4 sm:p-6">
        <DialogHeader className="text-left">
          <DialogTitle>{depoisDoContrato ? "Criar os grupos agora?" : "Criar os grupos do cliente"}</DialogTitle>
          <DialogDescription>
            {depoisDoContrato && "O contrato assinado está guardado. "}Nada sai antes do seu clique. Confira quem entra e os textos: é exatamente isto que será enviado.
          </DialogDescription>
        </DialogHeader>
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
          {isLoading && <p className="text-sm">Carregando…</p>}
          {error && <p role="alert" className="text-sm text-red-600">{error instanceof Error ? error.message : "Não foi possível carregar."}</p>}
          {previa && (
            <>
              {cartao("interno")}
              {cartao("cliente")}
              {previa.a_mao && (
                <div className="rounded-lg bg-muted/50 p-3 text-sm">
                  <p className="font-semibold">Depois, à mão no WhatsApp</p>
                  <ul className="mt-1 list-disc space-y-0.5 pl-5">
                    <li>{previa.a_mao.interno}</li>
                    <li>{previa.a_mao.cliente}</li>
                  </ul>
                  <p className="mt-1 text-xs text-muted-foreground">Grupo criado por aqui já sai com o Caio e o Conrado como admins.</p>
                </div>
              )}
              {!previa.cliente.tem_pasta && (
                <label className="flex items-start gap-2 text-sm">
                  <input type="checkbox" className="mt-1 h-4 w-4 shrink-0" checked={pasta} disabled={travado} onChange={(e) => setPasta(e.target.checked)} />
                  <span>Criar também a pasta no Drive. Ela fica aberta para quem tiver o link.</span>
                </label>
              )}
            </>
          )}
        </div>
        {(erro || impedimento) && <p role="alert" className="text-sm font-medium text-red-600 dark:text-red-400">{erro || impedimento}</p>}
        {previa && !impedimento && grupos.length > 0 && (
          <p className="text-sm">
            {grupos.includes("cliente")
              ? <>O cliente vai receber mensagem: <strong>{previa.cliente.aprovador_nome || previa.cliente.nome}, {telefone(previa.cliente.telefone)}</strong>.</>
              : "Só a equipe recebe mensagem. O cliente não é avisado."}
          </p>
        )}
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={onFechar} disabled={criar.isPending}>Agora não</Button>
          {previa?.pode_criar && !previa.chip_conectado && <Button variant="outline" onClick={() => { setErro(""); refetch(); }}>Conferir de novo</Button>}
          {previa?.pode_criar && (
            <Button className="bg-emerald-600 hover:bg-emerald-700 text-white" onClick={confirmar} disabled={criar.isPending || Boolean(impedimento) || grupos.length === 0}>
              {criar.isPending ? "Criando…" : grupos.length === 1 ? "Criar o grupo e enviar" : "Criar os grupos e enviar"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
