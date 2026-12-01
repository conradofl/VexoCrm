// Cor e ícone de cada caso da Torre, iguais em todos os componentes (claro e escuro).
import { AlertTriangle, MessageCircleMore, PauseCircle, Phone, WifiOff, type LucideIcon } from "lucide-react";
import type { CasoKey, Nivel } from "./torreFila";

export const CASO_VISUAL: Record<CasoKey, { Icon: LucideIcon; texto: string; fundo: string; anel: string }> = {
  chip: {
    Icon: WifiOff,
    texto: "text-red-600 dark:text-red-400",
    fundo: "bg-red-50 dark:bg-red-500/15",
    anel: "ring-red-500/40",
  },
  campanha: {
    Icon: PauseCircle,
    texto: "text-orange-600 dark:text-orange-400",
    fundo: "bg-orange-50 dark:bg-orange-500/15",
    anel: "ring-orange-500/40",
  },
  leads: {
    Icon: MessageCircleMore,
    texto: "text-violet-600 dark:text-violet-400",
    fundo: "bg-violet-50 dark:bg-violet-500/15",
    anel: "ring-violet-500/40",
  },
  contato: {
    Icon: Phone,
    texto: "text-sky-600 dark:text-sky-400",
    fundo: "bg-sky-50 dark:bg-sky-500/15",
    anel: "ring-sky-500/40",
  },
  falha: {
    Icon: AlertTriangle,
    texto: "text-pink-600 dark:text-pink-400",
    fundo: "bg-pink-50 dark:bg-pink-500/15",
    anel: "ring-pink-500/40",
  },
};

export const NIVEL_VISUAL: Record<Nivel, { rotulo: string; ponto: string; faixa: string; texto: string; fundo: string }> = {
  urgente: {
    rotulo: "Precisa de você agora",
    ponto: "bg-red-500",
    faixa: "bg-red-500",
    texto: "text-red-600 dark:text-red-400",
    fundo: "from-red-50 dark:from-red-500/10",
  },
  hoje: {
    rotulo: "Olhar hoje",
    ponto: "bg-amber-500",
    faixa: "bg-amber-500",
    texto: "text-amber-700 dark:text-amber-400",
    fundo: "from-amber-50 dark:from-amber-500/10",
  },
  em_dia: {
    rotulo: "Tudo certo",
    ponto: "bg-emerald-500",
    faixa: "bg-emerald-500",
    texto: "text-emerald-700 dark:text-emerald-400",
    fundo: "from-emerald-50 dark:from-emerald-500/10",
  },
};
