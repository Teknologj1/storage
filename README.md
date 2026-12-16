# Boxly — nome de trabalho

“O box ideal começa com uma foto.”

Aplicação independente para self-storage: portal próprio para operador e cliente, catálogo próprio de boxes, upload seguro de fotos, revisão de inventário, estimativa de volume/área e recomendação. A integração a sites e sistemas de terceiros fica para uma etapa futura.

## Executar localmente

Requer Node.js 22+, pnpm 10+ e Docker Desktop.

1. Copie apps/api/.env.example para apps/api/.env.
2. Inicie o PostgreSQL local com docker compose up -d.
3. Instale dependências com pnpm install.
4. Rode pnpm dev.
5. Abra http://127.0.0.1:5173/equipe/ e entre com o e-mail de `OWNER_EMAILS` e a senha de `LOCAL_AUTH_PASSWORD` (valores do .env.example).
6. O site tem quatro endereços: `/` (página de apresentação para clientes), `/estimar/` (estimativa e pedido de cotação, sem login), `/equipe/` (área da equipe) e `/privacidade/` (política de privacidade).

A API fica em http://127.0.0.1:4100. O tenant demo inclui boxes de exemplo. O portal chama `/api`; no modo local, o Vite encaminha essas chamadas para a API.

Verificações: `pnpm typecheck` confere os tipos de todos os pacotes e `pnpm test` roda os testes da API e do cálculo de recomendação. Com `TEST_DATABASE_URL` apontando para um banco PostgreSQL descartável (nome com "test"), `pnpm test` também roda os testes de integração: login, isolamento entre operações, sessão do cliente, gestão da equipe, limites e pedidos de cotação.

Para analisar fotos com IA, configure no arquivo apps/api/.env `VISION_PROVIDER=openai` com `OPENAI_API_KEY`, ou `VISION_PROVIDER=anthropic` com `ANTHROPIC_API_KEY`. Os modelos são configuráveis em `OPENAI_VISION_MODEL` e `ANTHROPIC_VISION_MODEL`. Nesses modos, as fotos são enviadas ao provedor para análise; o estimador pede o consentimento do cliente e nomeia o provedor.

Para comparar os dois provedores com fotos reais e medidas conhecidas, use `pnpm avaliar-visao` (casos na pasta `eval/`, que não vai para o Git). O passo a passo está em [`docs/avaliacao-visao.md`](docs/avaliacao-visao.md).

## Módulos

- apps/portal: portal da equipe (login, cotações, equipe, operação, catálogo, fluxo de fotos, revisão e histórico), página pública do cliente em `/estimar/` e política em `/privacidade/`.
- apps/api: API Fastify em `/api/*`, upload, persistência, pedidos de cotação e auditoria. `apps/api/scripts/avaliar-visao.ts` compara os provedores de IA.
- packages/estimation: cálculo determinístico de volume/área, recomendação e tabela de tamanhos típicos de itens.
- packages/vision-provider: interface de provedores, pedido compartilhado (`prompt.ts`), fixture demo e adaptadores OpenAI e Anthropic (Claude).
- packages/audit: contrato para trilha auditável.
- apps/api/src/schema.ts: esquema PostgreSQL aplicado na inicialização; apps/api/migrations/001_init.sql é a cópia para o SQL Editor do Supabase.
- vercel.json: serviços Vercel separados para API Fastify e portal Vite, com roteamento pelo mesmo domínio.
- docs/passo-a-passo-producao.md: passo a passo, em linguagem simples, para ligar a IA e colocar o MVP em produção.
- docs/deployment-vercel-supabase.md: configuração do Supabase e da Vercel, IA de visão, cotações e privacidade.
- docs/avaliacao-visao.md: como comparar os provedores de IA com casos reais.
- docs/plano-de-desenvolvimento-boxly.md: plano por fases e o que já foi entregue.

## Fluxo

1. O operador cadastra dimensões internas, porta e disponibilidade dos boxes.
2. O cliente autoriza o uso de fotos ou vídeos. Vídeos de até 60 segundos são amostrados no navegador em até oito quadros JPEG; só os quadros são enviados à API. Fotos aceitas: JPEG, PNG ou WebP.
3. Localmente, imagens ficam no disco por até 24 horas. Na Vercel, são salvas em bucket privado do Supabase Storage; a API registra hash, tamanho e tenant.
4. O provedor visual sugere itens e dimensões. O cliente pode corrigir quantidade e medidas, incluir e remover itens. Se a IA falhar, ele tenta de novo ou monta a lista à mão.
5. O motor versionado calcula volume/área e compara as restrições do catálogo.
6. O resultado e as alterações de inventário são registrados na auditoria.
7. O cliente pode pedir cotação: recebe um código `BX-XXXX` e o link do WhatsApp da operação. O pedido aparece em **Cotações** no painel, com fotos (guardadas por 30 dias), itens e box.

## Estado da implementação

O fluxo completo está pronto: fotos ou vídeo, análise por IA (OpenAI ou Claude), conferência da lista, box indicado, pedido de cotação e atendimento pelo painel. O modo padrão (`demo`) retorna itens fixos, para testar sem custo. A análise por IA não é uma medição validada; antes de escolher o provedor padrão, compare os dois com inventários medidos (`pnpm avaliar-visao`).

A auditoria registra hashes, versão de algoritmo, provedor/modelo, versão do prompt e correções. A limpeza local roda de hora em hora; no plano Hobby da Vercel, a limpeza é diária e a exclusão física pode atrasar até cerca de 24 horas após o prazo de retenção. A equipe entra com e-mail e senha (Supabase Auth via API) e só acessa a própria operação; os clientes usam o link de atendimento, com sessão própria e limites de uso. Cada empresa cliente é uma operação separada, criada no menu **Empresas** (administração da plataforma, `PLATFORM_ADMIN_EMAILS` ou `OWNER_EMAILS`), e pode ter matriz e filiais (**Unidades**), cada uma com catálogo, total e boxes livres por tamanho, link e equipe próprios. A cobrança é manual por enquanto: cada empresa tem plano, link de pagamento (Mercado Pago) e vencimento, e é bloqueada no dia seguinte ao vencimento até o pagamento ser registrado em **Empresas**. O primeiro dono vem de `OWNER_EMAILS`; o restante da equipe é cadastrado no menu **Equipe**, com senha temporária e troca obrigatória no primeiro acesso. A política de privacidade está em `/privacidade/` e lê razão social, CNPJ e e-mail de privacidade da tela **Operação** do painel. Com o Resend configurado (`RESEND_API_KEY`, `EMAIL_FROM`), a equipe recebe um e-mail a cada pedido de cotação e pode recuperar a senha por e-mail (**Esqueci minha senha**). O preço mensal de cada box fica no catálogo e só a equipe vê.

## Precisão e calibração

Uma foto comum não fornece escala e profundidade absolutas com segurança. O fluxo orienta múltiplas vistas, expõe as dimensões sugeridas para correção e deve reduzir confiança quando faltar uma referência física. A precisão comercial depende de calibrar o processo com objetos e volumes reais, inclusive caixas, móveis desmontados, itens empilháveis e objetos irregulares.

## Publicação

O portal e a API podem ser publicados juntos na Vercel como dois serviços no mesmo projeto. Depois do deploy, `/api/healthz` confirma que a função carrega e `/api/readyz` confirma banco e armazenamento ou diz qual variável corrigir. A API usa Supabase Postgres (transaction pooler) e um bucket privado do Supabase Storage. Configure os segredos server-side descritos em `apps/api/.env.example` e siga [`docs/deployment-vercel-supabase.md`](docs/deployment-vercel-supabase.md). O envio de código ao GitHub não conecta nem publica automaticamente o projeto Vercel.
