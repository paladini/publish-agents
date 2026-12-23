# Publicar no NPM

Os três pacotes estão prontos para publicação:

| Pacote | Versão |
|--------|--------|
| `@paladini/medium-publisher-mcp` | 1.0.0-beta.1 (tag `beta`) |
| `@paladini/tabnews-publisher-mcp` | 0.1.0 |
| `@paladini/linkedin-publisher-mcp` | 0.1.0 |

## Pré-requisitos

1. **Conta npm** com acesso ao scope `@paladini`
   - Se o org ainda não existir: https://www.npmjs.com/org/create
   - Ou publique sem scope (requer renomear os pacotes)

2. **Login local** (uma vez):

```powershell
npm login
npm whoami
```

## Publicar no npm (sempre local)

O npm não é publicado pelo GitHub Actions, para não gastar a cota da conta. Suba a versão no `package.json` do pacote e rode, na raiz do repositório:

```powershell
npm run publish:medium
```

Também existem `publish:tabnews` e `publish:linkedin`. O build roda antes automaticamente.

**Pré-releases:** `publish:medium` usa `--tag beta`, para uma beta nunca virar a versão padrão. Remova o `--tag beta` do script (no `package.json` da raiz) ao lançar a 1.0.0.

## Publicar no GitHub Packages (manual)

Workflow disparado só à mão; pula a versão se ela já existir:

```powershell
gh workflow run release.yml --ref master -f package=medium-publisher
```

## Instalar após publicação

```powershell
npm install -g @paladini/medium-publisher-mcp
npm install -g @paladini/linkedin-publisher-mcp
npm install -g @paladini/tabnews-publisher-mcp
```

MCP no Cursor:

```json
{
  "mcpServers": {
    "medium-publisher": { "command": "medium-publisher-mcp" },
    "linkedin-publisher": { "command": "linkedin-publisher-mcp" },
    "tabnews-publisher": { "command": "tabnews-publisher-mcp" }
  }
}
```
