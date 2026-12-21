import { Badge } from "@/components/ui/badge";
import { useLeadClientEvolutionInstanceStatus } from "@/hooks/useLeadClients";

interface EvolutionInstanceStatusBadgeProps {
  tenantId: string;
  instanceId: string;
  showProfileName?: boolean;
}

export function EvolutionInstanceStatusBadge({
  tenantId,
  instanceId,
  showProfileName = false,
}: EvolutionInstanceStatusBadgeProps) {
  const { data, isLoading } = useLeadClientEvolutionInstanceStatus(tenantId, instanceId);

  if (isLoading) return <Badge variant="outline" className="text-[10px] rounded-xl shrink-0">Status...</Badge>;
  if (!data) return null;

  return (
    <>
      <Badge
        variant={data.connected ? "default" : "destructive"}
        className="text-[10px] rounded-xl shrink-0"
        title={data.sessionLost ? "O WhatsApp encerrou a sessão deste chip. Remova a conexão e conecte de novo lendo o QR code." : undefined}
      >
        {data.connected ? "Conectado" : data.sessionLost ? "Sessão caiu" : "Desconectado"}
      </Badge>
      {data.ownerJid && (
        <Badge
          variant="outline"
          className="text-[10px] rounded-xl font-mono text-muted-foreground bg-white/50 dark:bg-black/20 shrink-0"
          title={data.profileName ? `WhatsApp: ${data.profileName}` : undefined}
        >
          +{data.ownerJid.split('@')[0]}
        </Badge>
      )}
      {showProfileName && data.profileName && (
        <Badge
          variant="outline"
          className="text-[10px] rounded-xl text-muted-foreground bg-white/50 dark:bg-black/20 truncate max-w-[150px] shrink-0"
          title={`Nome no WhatsApp: ${data.profileName}`}
        >
          {data.profileName}
        </Badge>
      )}
    </>
  );
}
