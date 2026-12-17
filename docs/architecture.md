# Arquitetura independente

## Módulos

- Portal: painel do operador (cotações, catálogo, histórico, equipe, operação), fluxo do cliente e política de privacidade.
- API: uploads, coordenação, persistência própria, pedidos de cotação e REST versionada.
- Vision Provider: contrato substituível; demo, OpenAI e Anthropic (Claude) são adaptadores. OpenAI e Claude usam o mesmo pedido e o mesmo esquema JSON (`prompt.ts`, versão `storage-inventory-4-pt-br`), com tamanhos típicos e âncoras de escala (porta, tomada, degrau). O pedido marca o que pode ficar em pé e manda medir móveis retráteis fechados.
- Estimation: cálculo determinístico, seleção de box e tabela de tamanhos típicos, sem dependência de IA. O cálculo `space-fit-0.3.0` escolhe o menor box em que tudo cabe:
  - a área de piso vem do **volume total**: os itens são arrumados até a altura útil do box (volume ÷ altura), nunca menos que o piso do maior item na sua melhor posição;
  - o que fica **em pé** (sofás, colchões, camas, mesas, bicicletas) usa a posição com menos piso que caiba na altura do box;
  - cada item precisa caber no piso do box (lados, não só a área) e passar pela porta pelos dois lados menores; o que fica em pé passa inclinado (80% do lado menor);
  - sobre esse piso, 32% de folga para circulação (`FLOOR_PACKING_FACTOR` = 0,68);
  - quando só cabe com algum item em pé, o resultado diz quais, começando pelos que mais liberam piso.
- Audit: eventos persistentes em PostgreSQL.
- ImageStorage: interface substituível; Supabase Storage privado na Vercel e diretório local no desenvolvimento.

## Dados e retenção

PostgreSQL guarda tenants (com nome e WhatsApp da operação), boxes, referências de imagens, estimativas (com os ids das fotos), pedidos de cotação e eventos de auditoria. A API calcula SHA-256, valida MIME e assinatura JPEG/PNG/WebP e agenda a exclusão após 24 horas. Quando o cliente pede cotação, as fotos daquela estimativa passam a vencer em 30 dias; pedidos fechados ou perdidos são apagados 12 meses após a última alteração. A limpeza diária (`/api/internal/cleanup`) aplica os dois prazos. A equipe vê as fotos de uma cotação só pela API (`/api/v1/quotes/:id/photos/:assetId`), nunca por link público. O limite por arquivo é 4 MB na Vercel e 8 MB no modo local; o portal reduz no navegador fotos acima de 3 MB. Na Vercel as imagens ficam em bucket privado do Supabase Storage; no modo local, em diretório local.

## Inicialização e diagnóstico

A API carrega sem acessar o banco. Na primeira requisição que precisa de dados, ela aplica o esquema (`src/schema.ts`, idempotente e serializado por advisory lock), confere ou cria o bucket privado e escolhe o provedor visual. Falhas viram um código e uma mensagem sem segredos, expostos em `/api/readyz` e na faixa de status do portal; a tentativa é refeita após alguns segundos.

## Identidade e acesso

- Operadores: login por e-mail e senha no Supabase Auth, sempre pela API (`/api/v1/auth/*`). Os tokens ficam em cookies HttpOnly, SameSite=Lax, restritos a `/api`; o portal não guarda nem lê tokens. A API confere o token no Supabase (com cache curto) e o renova com o cookie de renovação quando expira.
- Equipe: só os primeiros donos vêm de `OWNER_EMAILS`. Os demais são cadastrados por um dono no menu **Equipe** (`/api/v1/team`): a API cria a conta pela Admin API do Supabase Auth com uma senha temporária e marca `app_metadata.boxly_temporary_password`. Com essa marca, a API recusa tudo (`password_change_required`) até a pessoa criar a própria senha (`/api/v1/auth/password`). Donos mudam papéis, geram nova senha temporária e removem acesso; ninguém altera a si mesmo nem os donos de `OWNER_EMAILS`, e a senha de uma conta que também abre outra operação não é trocada por esse dono.
- Operação (tenant): vem de `tenant_members` pelo e-mail do login. Um cabeçalho `x-tenant-id` só escolhe entre as operações do próprio usuário. Toda consulta de estimativa, imagem e auditoria filtra pela operação.
- Empresas: cada empresa cliente é um tenant. A administração da plataforma (`PLATFORM_ADMIN_EMAILS`, ou `OWNER_EMAILS` quando ela não existe) lista e cria empresas em `/api/v1/admin/tenants`; criar uma empresa também cria a matriz, o catálogo de exemplo e o login do primeiro dono com senha temporária.
- Unidades: `tenant_units` guarda a matriz (sempre existe, id `matriz`) e as filiais. Catálogo (`storage_boxes`, chave `tenant_id, unit_id, box_id`), estimativas e sessões de cliente têm `unit_id`; a cotação segue a unidade da estimativa. `tenant_members.unit_id` nulo dá acesso à empresa inteira (donos sempre); preenchido, limita a pessoa àquela filial, e a API recusa (`unit_forbidden`) ou esconde (404) o resto. Donos gerenciam unidades em `/api/v1/units`.
- Boxes por tamanho: `storage_boxes.total_count` (quantos existem) e `free_count` (quantos estão livres), nulos = sem controle; livres nunca passam do total. Com 0 livres, o tamanho entra na recomendação como indisponível; `POST /api/v1/boxes/stock` soma ou subtrai, entre zero e o total.
- Cobrança: `tenants.plan`, `plan_price`, `payment_url` (link de assinatura do Mercado Pago, por enquanto fora do sistema) e `paid_until` (vencimento). A partir do dia seguinte ao vencimento (horário de Brasília), sem pagamento registrado, `operator()` responde 402 `subscription_overdue` e as sessões de cliente 403 `tenant_suspended`; a sessão do painel continua respondendo, com `tenant.billing`, para mostrar a tela de pagamento. A administração registra pagamentos em `/api/v1/admin/tenants/:id/payments` e não é bloqueada. Os planos ficam na tabela `plans` (nome, preço sugerido, `max_units`, `max_members`, `max_estimates`, `block_estimates`, `active`), editada pela administração em `/api/v1/admin/plans`; a empresa guarda o próprio `plan_price` (o preço do plano só sugere o de empresas novas) e pode ter limites próprios em `tenants.max_units`, `max_members`, `max_estimates` (nulo = o do plano; nulo no plano = sem limite). Ao chegar no limite, `POST /api/v1/units` e `POST /api/v1/team` respondem 403 `plan_limit_units`/`plan_limit_members`; nada existente é apagado. As estimativas contam por ciclo de vencimento (`usageCycle`: do dia do vencimento até a véspera do próximo; sem vencimento, o mês) e só bloqueiam (429 `plan_estimates_reached`) se o plano tiver `block_estimates`. `GET /api/v1/plan` dá à equipe o plano, os limites e o uso.
- Clientes: a página `/estimar/?empresa=<operação>` (e `&unidade=<filial>`) abre uma sessão de atendimento (cookie HttpOnly de 24 horas; o banco guarda só o SHA-256 do token). Rotas `/api/public/v1/*` aceitam apenas essa sessão e só enxergam fotos e estimativas criadas nela. O pedido de cotação só vale para uma estimativa da própria sessão, depois de conferida a lista, e é idempotente (o mesmo código volta).
- Site da empresa: `/embed.js` (arquivo estático do portal) desenha o botão flutuante ou, com `data-modo="pagina"`, um iframe para `/estimar/?embed=1`. Dentro do iframe, os navegadores bloqueiam o cookie de outro site (Safari sempre); por isso, com `embed: true`, `POST /api/public/v1/sessions` também devolve o token, que a página guarda só na memória e envia no cabeçalho `x-customer-session` (fora do iframe, o token continua só no cookie HttpOnly). A altura do iframe segue a página por `postMessage` (`boxly:height`). O painel `/equipe/` não abre dentro de outro site (`X-Frame-Options: DENY` e `frame-ancestors 'none'` no `vercel.json`, e uma trava no próprio script). Só `GET /api/public/v1/tenants/:id/brand` e `/logo` aceitam qualquer origem; o resto da API continua recusando origens de fora.
- Aparência: `tenants.brand_color`, `welcome_text` e o logo (`logo`, bytea de até 500 KB, que o painel reduz a 480 px antes de enviar). O logo é servido em `/api/public/v1/tenants/:id/logo?v=<versão>`, com cache longo; cada logo novo muda a versão. A página do cliente deriva da cor variantes legíveis (texto escurecido sobre branco, texto branco ou escuro sobre a cor).
- Donos: só eles alteram o nome, o WhatsApp e os dados da empresa da operação (`PUT /api/v1/tenant`) e gerenciam a equipe. A política de privacidade lê esses dados pela rota pública `/api/public/v1/privacy`, que devolve só o que é público (nome, razão social, CNPJ, e-mail de privacidade e WhatsApp).
- Limites: janelas fixas em `rate_limits` (PostgreSQL), válidas entre instâncias serverless; as chaves são hashes de endereço, e-mail ou sessão.
- Banco: RLS ligado em todas as tabelas, sem políticas, para que a Data API do Supabase não exponha nada; a API conecta como dona das tabelas.
- Desenvolvimento local sem Supabase: `LOCAL_AUTH_PASSWORD` substitui o Supabase Auth; nunca é usado na Vercel.

## Segurança atual

O consentimento explícito precede o upload, e o texto nomeia o provedor de IA ativo (lido de `/v1/meta`). Com o adaptador OpenAI, as imagens vão ao endpoint Responses com armazenamento de resposta desativado (`store: false`). Com o adaptador Anthropic, vão à Messages API; a Anthropic não usa dados da API para treinar modelos por padrão. O pedido de cotação exige uma autorização de contato separada. A política em `/privacidade/` descreve dados, finalidades, bases legais, prazos e direitos do titular.

Ainda faltam recuperação de senha por e-mail (hoje um dono gera uma senha temporária), exclusão imediata de fotos pelo cliente, monitoramento e revisão jurídica da política antes de produção. A allowlist CORS é apenas defesa de navegador; a autorização é feita pela sessão.

## Auditoria

Eventos vinculam tenant e estimativa a hashes dos arquivos, provedor/modelo, versão de prompt, versão do algoritmo, inventário confirmado e box recomendado. `vision.completed` grava também a duração e os tokens de entrada e saída, para medir o custo por análise. Pedidos de cotação geram `quote.requested` e `quote.updated`. Conteúdo bruto das fotos e dados de contato não são gravados no payload de auditoria.

## Precisão

O modelo visual identifica objetos e estima dimensões aproximadas. O volume calculado é determinístico sobre essas dimensões; não equivale a uma medição validada por instrumento. Use baixa confiança e revisão manual quando faltar escala, houver formas irregulares ou fotos insuficientes. A calibração requer um conjunto de fotos e volumes medidos coletados com autorização; `apps/api/scripts/avaliar-visao.ts` mede o erro de cada provedor nesses casos (veja `docs/avaliacao-visao.md`). Técnicas de medição 3D (segmentação + profundidade, marcadores, LiDAR) só entram se essa avaliação mostrar que o erro vem das medidas dos itens; a análise está em `docs/plano-de-desenvolvimento-boxly.md`.