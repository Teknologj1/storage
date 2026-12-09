# Boxly — plano de desenvolvimento e visão da aplicação

**Nome de trabalho:** Boxly  
**Frase de posicionamento:** “O box ideal começa com uma foto.”  
**Última atualização:** 9 de dezembro de 2026

## 1. Objetivo do produto

Boxly ajuda operações de self-storage a orientar clientes ao box adequado. O cliente envia fotos (ou um vídeo curto), a visão computacional sugere itens e dimensões, o cliente revisa o inventário, e o motor compara o volume e a área estimados ao catálogo de boxes.

O produto está sendo construído como aplicação independente. Conexões com sites, CRMs, sistemas de locação ou ferramentas de terceiros ficam para uma fase posterior, depois de validar o fluxo principal.

## 2. Usuários e fluxo principal

### Cliente

1. Inicia uma estimativa e aceita o processamento da mídia.
2. Envia fotos ou um vídeo pelo celular.
3. Recebe uma lista preliminar de objetos, quantidades e dimensões.
4. Corrige o que a análise visual não identificou bem.
5. Consulta o volume, a área de piso estimada, a confiança e a sugestão de box.

### Operador do self-storage

1. Configura os boxes com medidas internas, dimensões da porta e disponibilidade.
2. Consulta estimativas e histórico.
3. Usa o resultado como apoio ao atendimento e à locação.

O operador entra com e-mail e senha. A operação (tenant) de cada requisição vem do login, e o cliente usa um link de atendimento sem login, numa sessão que só enxerga as próprias estimativas.

## 3. Estado atual

Já existem:

- Portal responsivo com visão geral, catálogo de boxes, nova estimativa e histórico.
- API REST Fastify para upload de imagens, catálogo, estimativas, revisão e auditoria.
- Persistência PostgreSQL e adaptação para Supabase Storage privado.
- Vídeos de até 60 segundos processados no navegador, com amostragem de até oito quadros JPEG. O backend recebe os quadros como imagens; não armazena o vídeo original.
- Provedor de visão demonstrativo como padrão e adaptador OpenAI opcional.
- Cálculo determinístico de volume e área com versão do algoritmo.
- Revisão humana antes de apresentar a recomendação final.
- Registro de hashes e eventos de auditoria, sem incluir o conteúdo das fotos no payload de auditoria.
- Configuração Vercel Services para o portal e a API no mesmo projeto e domínio.
- Interface e mensagens da API em português; aba do navegador com o nome Boxly e ícone próprio.
- Login da equipe pelo Supabase Auth (via API, cookies HttpOnly), acesso por operação em `tenant_members` e primeiros donos definidos por `OWNER_EMAILS`.
- Menu **Equipe** para donos: cadastro com senha temporária, papéis, nova senha e remoção; troca de senha obrigatória no primeiro acesso.
- Site com três endereços: `/` (página de apresentação para clientes), `/estimar/` (estimativa do cliente) e `/equipe/` (área da equipe).
- Página pública do cliente (`/estimar/`, ou `/estimar/?empresa=<operação>` para outras operações) com sessão de atendimento de 24 horas.
- Limites de uso no PostgreSQL (login, sessões, imagens, estimativas e cota diária por operação) e RLS ligado em todas as tabelas.

A implantação da API foi revisada em 9 de dezembro de 2026. Três falhas impediam a API de funcionar na Vercel:

1. `vercel.json` inválido desde o commit `d06b653`: `includeFiles` em `services.api.functions` precisa ser texto, não lista. A Vercel recusava o deploy antes do build.
2. O pacote gerado pelo esbuild quebrava ao carregar (`Dynamic require of "node:events" is not supported`) e o `await app.listen()` travava a função, porque o runtime da Vercel intercepta `listen()`.
3. A conexão com o Supabase falharia com `sslmode=require` na URL: o node-postgres passa a exigir verificação do certificado, e o certificado do pooler não é reconhecido.

Também havia um erro no portal: ele consultava `/api/meta` em vez de `/api/v1/meta` e sempre mostrava "Não foi possível conectar à API".

Agora o construtor da Vercel empacota `apps/api/src/index.ts`, que exporta um handler `(req, res)`; a conexão usa TLS sem depender do `sslmode`; o esquema SQL está embutido no código; e `/api/readyz` informa o que falta configurar. O build foi validado com `vercel build` local e a função gerada foi exercitada contra PostgreSQL com TLS e uma simulação do Supabase Storage. O deploy real na Vercel foi confirmado: o portal publicado conecta à API e conclui estimativas.

## 4. Arquitetura e tecnologias

| Módulo | Responsabilidade |
| --- | --- |
| `apps/portal` | Interface web Vite para operador e cliente |
| `apps/api` | API Fastify, uploads, persistência, coordenação da estimativa e auditoria |
| `packages/vision-provider` | Contrato intercambiável entre visão demo e provedores de IA |
| `packages/estimation` | Cálculo de volume/área, seleção de box e versão do algoritmo |
| `packages/audit` | Tipos dos eventos de auditoria |
| Supabase Postgres | Tenants, catálogo, estimativas, referências a imagens e eventos |
| Supabase Storage | Bucket privado para imagens temporárias em produção |
| Vercel Services | Serviço `portal` e serviço `api`, roteados pelo mesmo domínio |

A API fica pública sob `/api/*`; o portal recebe as demais rotas. O portal chama a API pelo navegador no mesmo domínio. Hoje não há chamadas de servidor para servidor entre os dois serviços, portanto não há binding Vercel entre eles.

## 5. Recursos e limites atuais

- Fotos aceitas: JPEG, PNG e WebP.
- A API aceita de duas a oito referências de imagem por estimativa.
- Limite por imagem na Vercel: 4 MB.
- Vídeo de entrada: até 60 segundos; o navegador extrai até oito quadros para análise.
- Retenção pretendida da mídia: 24 horas; a limpeza na Vercel depende do cron configurado e da variável `CRON_SECRET`.
- A recomendação usa o catálogo configurado, incluindo dimensões de porta e disponibilidade.
- A confiança depende da qualidade e variedade das imagens e da existência de escala. Uma imagem comum não mede profundidade e dimensões absolutas com precisão garantida.
- O modo demo não produz medição real. O adaptador de IA precisa ser ativado e avaliado com dados de referência antes de uso comercial.

## 6. API disponível

Prefixo público: `/api`.

- `GET /healthz`: a função responde (sem acessar o banco).
- `GET /readyz`: banco, armazenamento e configuração prontos; em caso de falha, informa o código e a correção.
- `GET /v1/meta`: capacidades e limites publicados.
- `POST /v1/auth/login`, `GET /v1/auth/session`, `POST /v1/auth/logout`: sessão do operador.
- `POST /v1/uploads`: upload temporário de imagem (operador).
- `GET /v1/boxes` e `PUT /v1/boxes`: catálogo da operação do login.
- `GET /v1/estimates` e `POST /v1/estimates`: histórico e estimativa.
- `PUT /v1/estimates/{id}/review`: corrigir itens e calcular recomendação.
- `GET /v1/estimates/{id}`: consultar resultado.
- `GET /v1/estimates/{id}/audit`: consultar eventos de auditoria.
- `POST /public/v1/sessions`: abrir atendimento na página pública; `/public/v1/uploads`, `/public/v1/estimates`, `/public/v1/estimates/{id}` e `/public/v1/estimates/{id}/review` repetem o fluxo para o cliente.
- `GET /internal/cleanup`: limpeza autenticada pelo cron (fotos, sessões vencidas e janelas de limite).

O contrato detalhado está em [openapi.yaml](openapi.yaml).

## 7. Configuração e operação

As variáveis abaixo são nomes de configuração. Os valores secretos devem permanecer apenas na Vercel ou no ambiente local protegido; não devem ser registrados neste documento nem no Git:

- `DATABASE_URL` ou `POSTGRES_URL`: conexão TLS ao PostgreSQL, preferencialmente transaction pooler Supabase.
- `DATABASE_CA_CERT` (opcional): certificado CA do Supabase para verificação completa do TLS.
- `SUPABASE_URL`, `SUPABASE_SECRET_KEY`: acesso server-side ao projeto e ao bucket privado.
- `SUPABASE_STORAGE_BUCKET`: nome do bucket.
- `SUPABASE_PUBLISHABLE_KEY` (opcional): chave pública usada no login; sem ela, a API usa a secret key.
- `OWNER_EMAILS`: primeiros donos da operação principal (o restante da equipe é cadastrado pelo menu Equipe).
- `DAILY_ESTIMATE_LIMIT` (opcional): estimativas por operação em 24 horas (padrão 200).
- `LOCAL_AUTH_PASSWORD`: apenas no desenvolvimento local sem Supabase.
- `VISION_PROVIDER`: `demo` ou `openai`.
- `OPENAI_API_KEY`, `OPENAI_VISION_MODEL`: necessários quando o provedor OpenAI estiver ativo.
- `ALLOWED_ORIGINS`: origens de navegador aceitas.
- `CRON_SECRET`: autenticação do endpoint de limpeza.
- `UPLOAD_DIR`: diretório de mídia no ambiente local.

O esquema PostgreSQL é aplicado automaticamente a partir de `apps/api/src/schema.ts`; `apps/api/migrations/001_init.sql` é a cópia idêntica para o SQL Editor. Instruções de deploy, bucket e conexão estão em [deployment-vercel-supabase.md](deployment-vercel-supabase.md).

## 8. Plano de desenvolvimento

### Fase 0 — concluir a implantação (concluída)

- Confirmar build e runtime dos dois serviços na Vercel.
- Validar `/api/healthz`, `/api/readyz`, `/api/v1/meta` e conexão com Supabase.
- Executar o fluxo de upload e revisão no domínio de produção com conteúdo de demonstração.
- Confirmar que a migration SQL está incluída e que o cron está autenticado.

**Pronto quando:** a API responde sem erro, inicializa banco e storage, e o portal consegue consultar os endpoints básicos.

Situação: concluída em 9 de dezembro de 2026. O portal publicado conecta à API, faz upload, estimativa e revisão.

### Fase 1 — tornar seguro o piloto com clientes (em andamento)

- [x] Implementar login para operadores e sessão para clientes.
- [x] Derivar o tenant da identidade autenticada; parar de aceitar tenant como autorização implícita no request.
- [x] Aplicar autorização tenant-scoped em catálogo, imagens, estimativas e auditoria.
- [x] Adicionar rate limiting, limites de uso e proteção contra abuso de upload.
- [x] Ligar RLS nas tabelas para fechar a Data API do Supabase.
- [x] Gerir a equipe pelo portal: cadastrar por e-mail com senha temporária, definir papel (dono/operador), gerar nova senha e remover acesso.
- [x] Troca de senha obrigatória no primeiro acesso e **Minha conta → Alterar senha** para todos.
- [ ] Configurar envio de e-mail próprio (SMTP) no Supabase. É pré-requisito da recuperação de senha da equipe e do código de acesso do cliente (Fase 3).
- [ ] Recuperação de senha por e-mail, sem depender de um dono.
- [ ] Definir consentimento, retenção e exclusão para fotos e quadros de vídeo, incluindo exclusão imediata pelo cliente. Incluir o prazo de guarda das fotos de estimativas com cotação solicitada (hoje todas são excluídas em 24 horas) e dos dados de contato do cliente (Fase 3).
- [ ] Revisar CORS, segredos, logs e política de privacidade; publicar a política na página do cliente.
- [ ] Permitir renomear a operação e criar novas operações pelo portal.

**Pronto quando:** um tenant não consegue consultar ou alterar registros de outro; segredos não chegam ao navegador; o ciclo de mídia e consentimento está documentado e verificável.

### Fase 2 — validar qualidade da estimativa

- Criar conjunto autorizado de fotos e inventários medidos.
- Definir protocolo de captura com múltiplas vistas e referência de escala.
- Avaliar objetos unitários, caixas, móveis desmontados, empilhamento e objetos irregulares.
- Medir erro de volume/área, taxa de correção humana, confiança e escolha de box.
- Ajustar prompts e modelo por métricas, mantendo trilha de versões.
- Melhorar revisão do inventário para vídeo e baixa confiança.

**Pronto quando:** métricas de erro e limites de uso estão documentados, e estimativas incertas são encaminhadas para revisão sem prometer precisão instrumental.

### Fase 3 — validar o fluxo comercial

Solicitação de cotação e área do cliente (decidido em 9 de dezembro de 2026):

- Depois da estimativa, botão **Solicitar cotação**. A estimativa continua sem cadastro; o cliente só se identifica nesse momento.
- Identificação por **código enviado ao e-mail**, sem senha (Supabase Auth OTP; depende do SMTP da Fase 1). O cliente informa nome, WhatsApp e e-mail. Contas de clientes ficam separadas das contas da equipe.
- Cada solicitação recebe um **código da consulta** curto (por exemplo `BX-7K3Q`).
- O botão registra a solicitação no painel, numa fila **Cotações solicitadas** com o código, a estimativa revisada, as fotos e o contato, e abre o **WhatsApp da empresa** com uma mensagem pronta contendo o código. O número do WhatsApp é cadastrado no painel, por operação.
- A equipe busca pelo código, confere a estimativa e as fotos e marca a situação: nova, em atendimento, cotação enviada, fechada ou perdida.
- **Minha área** do cliente: entrar com o código do e-mail, ver as próprias solicitações com a situação, as estimativas anteriores e fazer uma nova.

Demais itens:

- Melhorar catálogo por unidade: dimensões, restrições, disponibilidade e regras operacionais.
- Adicionar relatório de conversão do fluxo até contato/reserva, sem registrar dados desnecessários.
- Testar com uma operação piloto e acompanhar erros, abandono e tempo de atendimento.
- Definir níveis de serviço, suporte e custo por análise.

**Pronto quando:** a operação consegue manter catálogo e medir se a recomendação reduz tempo de atendimento e ajuda a escolher o box.

### Fase 4 — preparar integrações externas

- Publicar documentação de API, autenticação, chaves por cliente e versionamento.
- Criar widget incorporável e exemplos de integração para sites.
- Planejar webhooks e conectores de disponibilidade/reserva após existir sistema-alvo definido.
- Separar limites, logs e configurações por empresa.

**Pronto quando:** uma empresa integra o fluxo sem compartilhar credenciais de operador e consegue testar em sandbox.

### Fase 5 — acompanhamento do box pelo cliente

- Ligar a locação ao cadastro do cliente: box contratado, datas e situação, desde a estimativa e a cotação que deram origem a ela.
- Mostrar em **Minha área** o histórico do box: cada visita e cada abertura, com data e hora.
- Receber os eventos de acesso do sistema de controle de acesso ou fechadura da unidade (integração da Fase 4) e guardá-los por cliente e box.
- Definir prazo de guarda e quem vê os registros de acesso, que são dados pessoais.

**Pronto quando:** o cliente acompanha num só lugar a estimativa, a cotação, a locação e o histórico de acessos ao próprio box.

## 9. Decisões e itens fora do escopo atual

- O modelo permanece independente; não há conexão ativa com sistemas de terceiros.
- O portal/API ainda não devem ser usados com dados reais até autenticação e autorização por tenant estarem prontas.
- A IA fornece estimativas visuais, não medições certificadas.
- Cliente: identificação por código no e-mail (sem senha), pedida só ao solicitar cotação; a estimativa continua sem cadastro. Decidido em 9 de dezembro de 2026; implementação na Fase 3.
- Solicitação de cotação: registra na fila do painel e abre o WhatsApp da empresa com o código da consulta. Implementação na Fase 3.
- O vídeo é convertido em quadros no cliente; análise direta de vídeo no backend não está no escopo atual.
- A escolha final do provedor visual, modelo e preço por análise depende de avaliação de qualidade, custo e privacidade.

## Referências internas

- [README do projeto](../README.md)
- [Arquitetura](architecture.md)
- [Deploy Vercel e Supabase](deployment-vercel-supabase.md)
- [Contrato OpenAPI](openapi.yaml)
