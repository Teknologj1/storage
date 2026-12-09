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

## Segurança atual

O consentimento explícito precede o upload. Se o adaptador OpenAI for ativado, as imagens são enviadas ao endpoint Responses com armazenamento de resposta desativado. A interface informa o processamento por provedor externo.

Ainda faltam login, autenticação de API, autorização de tenant, limitação de abuso, criptografia gerenciada para arquivos, monitoramento e avaliação de risco/privacidade para produção. A allowlist CORS é apenas defesa de navegador e não substitui autenticação. Não exponha este ambiente de desenvolvimento na internet.

## Auditoria

Eventos vinculam tenant e estimativa a hashes dos arquivos, provedor/modelo, versão de prompt, versão do algoritmo, inventário confirmado e box recomendado. Conteúdo bruto das fotos não é gravado no payload de auditoria.

## Precisão

O modelo visual identifica objetos e estima dimensões aproximadas. O volume calculado é determinístico sobre essas dimensões; não equivale a uma medição validada por instrumento. Use baixa confiança e revisão manual quando faltar escala, houver formas irregulares ou fotos insuficientes. A calibração requer um conjunto de fotos e volumes medidos coletados com autorização.