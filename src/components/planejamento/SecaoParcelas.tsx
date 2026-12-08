import { createServerSupabase } from "@/lib/supabase/server";
import { partesNoFuso } from "@/lib/financeiro/fechamento";
import { Money } from "@/components/ui/Money";
import { Card } from "@/components/ui/Card";
import { agruparParcelas, type TxParcela } from "@/lib/importacao/parcelas";
import { ParcelasLista } from "./ParcelasLista";
import { todas } from "@/lib/supabase/todas";
import { vencimentoDaFatura } from "@/lib/financeiro/fatura";

export async function SecaoParcelas() {
  const supabase = await createServerSupabase();
  const { ano, mes } = partesNoFuso(new Date(), "America/Sao_Paulo");
  const [txsRes, cardsRes, invoicesRes] = await Promise.all([
    todas((de, ate) => supabase.from("transactions")
      .select("id, grupo_parcela, card_id, descricao, valor_centavos, total_parcelas, parcela_n, invoice_id")
      .gt("total_parcelas", 1).not("card_id", "is", null).order("id").range(de, ate)),
    supabase.from("cards").select("id, nome, dia_fechamento, dia_vencimento, dias_fechamento_antes"),
    supabase.from("invoices").select("id, competencia_ano, competencia_mes"),
  ]);
  const erro = txsRes.error ?? cardsRes.error ?? invoicesRes.error;
  if (erro) throw new Error(`Falha ao carregar as parcelas: ${erro.message}`);

  const nomeCartao = new Map((cardsRes.data ?? []).map((c) => [c.id, c.nome]));
  // parcela deste mês = soma das parcelas cuja fatura (competência) é o mês atual
  const compPorInvoice = new Map((invoicesRes.data ?? []).map((i) => [i.id, { ano: i.competencia_ano, mes: i.competencia_mes }]));
  const parcelaDoMes = (txsRes.data ?? []).reduce((s, t) => {
    const comp = t.invoice_id ? compPorInvoice.get(t.invoice_id) : null;
    return comp && comp.ano === ano && comp.mes === mes ? s + t.valor_centavos : s;
  }, 0);
  const txs: TxParcela[] = (txsRes.data ?? []).map((t) => ({
    id: t.id,
    grupo_parcela: t.grupo_parcela,
    card_id: t.card_id,
    descricao: t.descricao,
    valor_centavos: t.valor_centavos,
    total_parcelas: t.total_parcelas,
    parcela_n: t.parcela_n,
    cartaoNome: t.card_id ? nomeCartao.get(t.card_id) ?? "cartão" : "cartão",
  }));
  const compras = agruparParcelas(txs);
  const ativas = compras.filter((c) => !c.quitada);
  const restanteTotal = ativas.reduce((s, c) => s + c.valorParcelaCentavos * c.faltam, 0);

  // finalizada = já chegou à última parcela E a fatura dela é de um mês que já
  // passou. Enquanto a última parcela ainda está numa fatura deste mês (ou
  // futura), a compra continua na lista.
  const idxHoje = ano * 12 + mes;
  const porId = new Map((txsRes.data ?? []).map((t) => [t.id, t]));
  const cartaoPorId = new Map((cardsRes.data ?? []).map((c) => [c.id, c]));
  // fatura (competência) mais recente da compra = onde está a última parcela
  const ultimaComp = (c: (typeof compras)[number]) => {
    let melhor: { ano: number; mes: number } | null = null;
    for (const id of c.txIds) {
      const inv = porId.get(id)?.invoice_id;
      const comp = inv ? compPorInvoice.get(inv) : null;
      if (comp && (!melhor || comp.ano * 12 + comp.mes > melhor.ano * 12 + melhor.mes)) melhor = comp;
    }
    return melhor;
  };
  const finalizada = (c: (typeof compras)[number]) => {
    const u = c.quitada ? ultimaComp(c) : null;
    return !!u && u.ano * 12 + u.mes < idxHoje;
  };
  const pad = (n: number) => String(n).padStart(2, "0");
  // "quitada em 10/11/2026": vencimento da fatura que trouxe a última parcela
  const ultimaVence = (c: (typeof compras)[number]) => {
    const u = c.quitada ? ultimaComp(c) : null;
    const card = cartaoPorId.get(c.cardId);
    if (!u || !card) return null;
    const v = vencimentoDaFatura(card, u);
    return `${pad(v.dia)}/${pad(v.mes)}/${v.ano}`;
  };
  const visiveis = compras.filter((c) => !finalizada(c));
  const finalizadas = compras.filter(finalizada);
  const paraView = (lista: typeof compras) => lista.map((c) => ({
    chave: c.chave, descricao: c.descricao, cartaoNome: c.cartaoNome,
    valorParcelaCentavos: c.valorParcelaCentavos, total: c.total, ultima: c.ultima,
    faltam: c.faltam, quitada: c.quitada, txIds: c.txIds,
    ultimaVence: ultimaVence(c), finalizada: finalizada(c),
  }));

  return (
    <div className="flex flex-col gap-6">
      <p className="text-sm text-[var(--muted)]">
        Compras parceladas nos cartões e quantas parcelas faltam. Ao importar a fatura seguinte, a parcela é ligada automaticamente à mesma compra.
      </p>

      <div className="flex flex-wrap gap-3">
        <div className="flex-1 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-4 py-3">
          <div className="text-xs text-[var(--muted)]">Parcelas neste mês</div>
          <Money centavos={parcelaDoMes} tamanho="lg" />
        </div>
        <div className="flex-1 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-4 py-3">
          <div className="text-xs text-[var(--muted)]">Ainda a pagar (todas)</div>
          <Money centavos={restanteTotal} tamanho="lg" />
        </div>
      </div>

      {visiveis.length === 0 ? (
        <Card><p className="text-sm text-[var(--muted)]">
          {finalizadas.length
            ? "Nenhuma compra parcelada em andamento."
            : "Nenhuma compra parcelada por enquanto. Elas aparecem aqui quando você importa uma fatura com parcelas (ex.: “3/12”) ou lança uma compra parcelada."}
        </p></Card>
      ) : (
        <Card>
          <ParcelasLista compras={paraView(visiveis)} />
        </Card>
      )}

      {/* finalizadas ficam escondidas, num bloco que abre se quiser conferir */}
      {finalizadas.length > 0 && (
        <details className="group rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-4 py-3">
          <summary className="cursor-pointer list-none text-sm text-[var(--muted)]">
            <span className="group-open:hidden">▸</span><span className="hidden group-open:inline">▾</span>{" "}
            {finalizadas.length} compra{finalizadas.length === 1 ? "" : "s"} parcelada{finalizadas.length === 1 ? "" : "s"} já finalizada{finalizadas.length === 1 ? "" : "s"}
          </summary>
          <div className="mt-3">
            <ParcelasLista compras={paraView(finalizadas)} />
          </div>
        </details>
      )}
    </div>
  );
}
