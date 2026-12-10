import { useState } from "react";
import { Loader2, Tags } from "lucide-react";
import { Button } from "@/components/ui/button";
import { TagMultiSelect } from "@/components/leads/TagMultiSelect";

export interface TagAudienceOption {
  tag: string;
  count: number;
}

interface TagAudiencePickerProps {
  tags: ReadonlyArray<TagAudienceOption>;
  isLoading?: boolean;
  onUse: (tags: string[]) => Promise<void> | void;
}

/**
 * Público por TAG direto no passo "Base de Leads" da campanha (10/12/2026, Tinge Brasil): antes só dava para escolher
 * planilha importada aqui, e a tag de clientes que o dono definiu obrigava a exportar e reimportar a base para virar
 * "planilha". Agora a pessoa marca a tag e o público sai do Banco de Dados (mesmo caminho do "Criar campanha" de lá).
 */
export function TagAudiencePicker({ tags, isLoading = false, onUse }: TagAudiencePickerProps) {
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  const total = tags.filter((t) => selected.includes(t.tag)).reduce((acc, t) => acc + t.count, 0);

  const usar = async () => {
    if (selected.length === 0) return;
    setBusy(true);
    try {
      await onUse(selected);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2 rounded-xl border border-border bg-muted/10 p-3" data-testid="tag-audience-picker">
      <p className="flex items-center gap-1.5 text-xs font-semibold text-slate-500">
        <Tags className="h-3.5 w-3.5" />
        Ou escolha por tag do Banco de Dados
      </p>
      {isLoading ? (
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="h-3.5 w-3.5 animate-spin" /> Carregando tags…
        </p>
      ) : tags.length === 0 ? (
        <p className="text-xs text-muted-foreground">Nenhuma tag nos leads desta empresa.</p>
      ) : (
        <>
          <TagMultiSelect
            selectedTags={selected}
            onChange={setSelected}
            tags={tags}
            label="Tags"
            placeholder="Buscar tag (ex.: clientes)"
            helperText="Entram os leads que tiverem QUALQUER UMA das tags marcadas."
            data-testid="campaign-source-tag-select"
          />
          <Button
            type="button"
            size="sm"
            className="h-8 text-xs"
            disabled={selected.length === 0 || busy}
            onClick={() => void usar()}
            data-testid="use-tag-audience"
          >
            {busy ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : null}
            {selected.length === 0
              ? "Marque uma ou mais tags"
              : `Usar estes leads (até ${total.toLocaleString("pt-BR")})`}
          </Button>
        </>
      )}
    </div>
  );
}
