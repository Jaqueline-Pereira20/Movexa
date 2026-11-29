import { X } from 'lucide-react';

export const TERMS_DATE = '29/11/2026';

// Ao mudar uma regra no sistema (taxas, prazos, cancelamento), atualize este texto.
const common = [
  ['Quem pode usar', ['O cadastro exige e-mail institucional do IFCE, Unifor, Unichristus, UFC ou UECE.', 'Você é responsável pelas informações da sua conta e por manter sua senha em sigilo.']],
  ['Condutas proibidas', ['É proibido anunciar itens ilegais, falsificados, furtados ou que violem direitos autorais, como cópias não autorizadas.', 'Também são proibidos golpes, ofensas, informações falsas e comprovantes adulterados.', 'A administração pode rejeitar anúncios, cancelar negociações e bloquear contas que descumpram estas regras.']],
  ['Pagamentos', ['Nesta versão, os pagamentos são simulados: o site registra o que foi informado e as decisões da administração, mas não movimenta dinheiro.', 'Informar um pagamento não significa que ele foi aprovado. A aprovação é feita pela administração.']],
  ['Dados pessoais', ['A Movexa usa seus dados de cadastro, anúncios, mensagens, pagamentos informados e comprovantes para operar a plataforma.', 'Participantes de uma negociação veem o nome um do outro, as mensagens e os comprovantes. A administração pode consultar esses registros e seu e-mail.', 'Você pode pedir acesso, correção ou exclusão dos seus dados pelo contato abaixo, nos limites da Lei Geral de Proteção de Dados (Lei nº 13.709/2018).']],
  ['Disposições gerais', ['Estes termos não limitam direitos previstos em lei, inclusive no Código de Defesa do Consumidor.', 'Os termos podem ser atualizados; a data da versão aparece nesta tela.', 'Dúvidas: oi@movexa.com.br.']]
];

const terms = {
  buyer: {
    label: 'Comprador',
    sections: [
      ['Antes de comprar', ['Confira a descrição, a conservação, o preço e a localização e tire dúvidas no chat.', 'Na compra ou no aluguel, você paga o preço do anúncio mais a comissão de 12% da Movexa. Na troca, cada participante paga R$ 3,90. Doações são gratuitas.', 'O pagamento só pode ser informado depois que o anunciante aceita a negociação.']],
      ['Recebimento', ['Em vendas e aluguéis, envie uma foto ou um texto e confirme o recebimento somente depois de estar com o produto.']],
      ['Arrependimento: apenas 7 dias corridos', ['Em vendas, você pode desistir até 23h59 (horário de Brasília) do 7º dia corrido após confirmar o recebimento. Antes da confirmação, também pode desistir.', 'Depois do 7º dia, não é possível desistir pela plataforma.', 'Para desistir, use "Desistir da compra" na negociação e informe o motivo. Devolva o produto ao vendedor, no estado em que o recebeu, combinando a devolução pelo chat.', 'A administração analisa o reembolso do valor pago, incluindo a comissão.']],
      ['Aluguel, troca e doação', ['O prazo de 7 dias vale para vendas. Nas demais modalidades, o cancelamento pela plataforma só é possível antes do registro de comprovante; depois disso, fale com a administração.']]
    ]
  },
  seller: {
    label: 'Vendedor',
    sections: [
      ['Anúncios', ['Anuncie apenas materiais que você pode vender, alugar, trocar ou doar, com descrição e fotos verdadeiras.', 'Todo anúncio passa pela aprovação da administração.']],
      ['Preço e taxas', ['Em venda e aluguel, a comissão de 12% é somada ao seu preço e paga pelo comprador; o valor destinado a você é o preço anunciado.', 'Na troca, cada participante paga R$ 3,90. Doações são gratuitas.']],
      ['Entrega', ['Entregue o produto conforme anunciado e dentro do prazo mostrado na negociação.']],
      ['Quando o valor é liberado', ['Em vendas, a liberação exige pagamento aprovado, recebimento confirmado pelo comprador e o fim do prazo de 7 dias corridos para desistência.', 'Em aluguéis, exige pagamento aprovado e recebimento confirmado.']],
      ['Desistência e cancelamento', ['O comprador pode desistir de uma venda até 23h59 (horário de Brasília) do 7º dia corrido após confirmar o recebimento. Nesse caso, a venda é cancelada, você não recebe o valor e deve receber o produto de volta.', 'Você pode cancelar uma negociação somente antes do registro de comprovante, informando o motivo.', 'A administração pode cancelar negociações com problemas e analisar reembolsos.']]
    ]
  }
};

export default function Terms({ role, onChange, onClose }) {
  const current = terms[role];
  return (
    <div className="modal-backdrop terms-backdrop" onClick={(event) => event.target === event.currentTarget && onClose()}>
      <section className="modal terms-modal" role="dialog" aria-modal="true" aria-labelledby="terms-title">
        <button type="button" className="modal-close" onClick={onClose} aria-label="Fechar termos"><X /></button>
        <span className="eyebrow">VERSÃO DE {TERMS_DATE}</span>
        <h2 id="terms-title">Termos de uso: {current.label.toLowerCase()}</h2>
        <div className="finance-filters">
          {Object.entries(terms).map(([key, item]) => (
            <button type="button" key={key} className={key === role ? 'active' : ''} onClick={() => onChange(key)}>{item.label}</button>
          ))}
        </div>
        <div className="terms-text" key={role}>
          {[...current.sections, ...common].map(([title, items]) => (
            <section key={title}>
              <h3>{title}</h3>
              <ul>{items.map((item) => <li key={item}>{item}</li>)}</ul>
            </section>
          ))}
        </div>
        <button type="button" className="btn btn-orange" onClick={onClose}>Fechar</button>
      </section>
    </div>
  );
}
