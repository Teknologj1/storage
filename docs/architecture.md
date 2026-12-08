# Arquitetura independente

## Módulos

- Portal: painel do operador, catálogo, fluxo do cliente e histórico.
- API: uploads, coordenação, persistência própria e REST versionada.
- Vision Provider: contrato substituível; demo e OpenAI são adaptadores.
- Estimation: cálculo determinístico e seleção de box, sem dependência de IA.
- Audit: eventos persistentes em PostgreSQL.
- ImageStorage: arquivos locais temporários com interface substituível.

## Dados e retenção

PostgreSQL guarda tenants, boxes, referências de imagens, estimativas e eventos de auditoria. O armazenamento de imagens local calcula SHA-256, valida MIME e assinatura JPEG/PNG/WebP, limita cada arquivo a 8 MB e agenda exclusão após 24 horas. O modo local usa volume Docker e diretório local.

## Segurança atual

O consentimento explícito precede o upload. Se o adaptador OpenAI for ativado, as imagens são enviadas ao endpoint Responses com armazenamento de resposta desativado. A interface informa o processamento por provedor externo.

Ainda faltam login, autenticação de API, autorização de tenant, limitação de abuso, criptografia gerenciada para arquivos, monitoramento e avaliação de risco/privacidade para produção. A allowlist CORS é apenas defesa de navegador e não substitui autenticação. Não exponha este ambiente de desenvolvimento na internet.

## Auditoria

Eventos vinculam tenant e estimativa a hashes dos arquivos, provedor/modelo, versão de prompt, versão do algoritmo, inventário confirmado e box recomendado. Conteúdo bruto das fotos não é gravado no payload de auditoria.

## Precisão

O modelo visual identifica objetos e estima dimensões aproximadas. O volume calculado é determinístico sobre essas dimensões; não equivale a uma medição validada por instrumento. Use baixa confiança e revisão manual quando faltar escala, houver formas irregulares ou fotos insuficientes. A calibração requer um conjunto de fotos e volumes medidos coletados com autorização.