# Arquitetura independente

## Módulos

- Portal: painel do operador, catálogo, fluxo do cliente e histórico.
- API: uploads, coordenação, persistência própria e REST versionada.
- Vision Provider: contrato substituível; demo e OpenAI são adaptadores.
- Estimation: cálculo determinístico e seleção de box, sem dependência de IA.
- Audit: eventos persistentes em PostgreSQL.
- ImageStorage: interface substituível; Supabase Storage privado na Vercel e diretório local no desenvolvimento.

## Dados e retenção

PostgreSQL guarda tenants, boxes, referências de imagens, estimativas e eventos de auditoria. A API calcula SHA-256, valida MIME e assinatura JPEG/PNG/WebP e agenda a exclusão após 24 horas. O limite por arquivo é 4 MB na Vercel e 8 MB no modo local; o portal reduz no navegador fotos acima de 3 MB. Na Vercel as imagens ficam em bucket privado do Supabase Storage; no modo local, em diretório local.

## Inicialização e diagnóstico

A API carrega sem acessar o banco. Na primeira requisição que precisa de dados, ela aplica o esquema (`src/schema.ts`, idempotente e serializado por advisory lock), confere ou cria o bucket privado e escolhe o provedor visual. Falhas viram um código e uma mensagem sem segredos, expostos em `/api/readyz` e na faixa de status do portal; a tentativa é refeita após alguns segundos.

## Identidade e acesso

- Operadores: login por e-mail e senha no Supabase Auth, sempre pela API (`/api/v1/auth/*`). Os tokens ficam em cookies HttpOnly, SameSite=Lax, restritos a `/api`; o portal não guarda nem lê tokens. A API confere o token no Supabase (com cache curto) e o renova com o cookie de renovação quando expira.
- Equipe: só os primeiros donos vêm de `OWNER_EMAILS`. Os demais são cadastrados por um dono no menu **Equipe** (`/api/v1/team`): a API cria a conta pela Admin API do Supabase Auth com uma senha temporária e marca `app_metadata.boxly_temporary_password`. Com essa marca, a API recusa tudo (`password_change_required`) até a pessoa criar a própria senha (`/api/v1/auth/password`). Donos mudam papéis, geram nova senha temporária e removem acesso; ninguém altera a si mesmo nem os donos de `OWNER_EMAILS`, e a senha de uma conta que também abre outra operação não é trocada por esse dono.
- Operação (tenant): vem de `tenant_members` pelo e-mail do login. Um cabeçalho `x-tenant-id` só escolhe entre as operações do próprio usuário. Toda consulta de estimativa, imagem e auditoria filtra pela operação.
- Clientes: a página `/estimar/?empresa=<operação>` abre uma sessão de atendimento (cookie HttpOnly de 24 horas; o banco guarda só o SHA-256 do token). Rotas `/api/public/v1/*` aceitam apenas essa sessão e só enxergam fotos e estimativas criadas nela.
- Limites: janelas fixas em `rate_limits` (PostgreSQL), válidas entre instâncias serverless; as chaves são hashes de endereço, e-mail ou sessão.
- Banco: RLS ligado em todas as tabelas, sem políticas, para que a Data API do Supabase não exponha nada; a API conecta como dona das tabelas.
- Desenvolvimento local sem Supabase: `LOCAL_AUTH_PASSWORD` substitui o Supabase Auth; nunca é usado na Vercel.

## Segurança atual

O consentimento explícito precede o upload. Se o adaptador OpenAI for ativado, as imagens são enviadas ao endpoint Responses com armazenamento de resposta desativado. A interface informa o processamento por provedor externo.

Ainda faltam recuperação de senha por e-mail (hoje um dono gera uma senha temporária), exclusão imediata de fotos pelo cliente, monitoramento e avaliação de risco/privacidade para produção. A allowlist CORS é apenas defesa de navegador; a autorização é feita pela sessão.

## Auditoria

Eventos vinculam tenant e estimativa a hashes dos arquivos, provedor/modelo, versão de prompt, versão do algoritmo, inventário confirmado e box recomendado. Conteúdo bruto das fotos não é gravado no payload de auditoria.

## Precisão

O modelo visual identifica objetos e estima dimensões aproximadas. O volume calculado é determinístico sobre essas dimensões; não equivale a uma medição validada por instrumento. Use baixa confiança e revisão manual quando faltar escala, houver formas irregulares ou fotos insuficientes. A calibração requer um conjunto de fotos e volumes medidos coletados com autorização.