# Full House — Mesa (versão online)

Site próprio da mesa do Full House, sem depender do Claude: login, campanhas compartilhadas entre mestre e jogadores, fichas, ameaças, bestiário, mini-games, módulos e o Livro de Regras.

- **Hospedagem:** GitHub Pages (grátis)
- **Login e banco de dados:** Firebase (plano gratuito "Spark", sem cartão)

## O que tem no site

| Aba | Mestre | Jogador |
|---|---|---|
| Fichas | vê e edita as fichas de todo o grupo; **Imprimir** gera a ficha no modelo do Livro de Regras, com a cor do módulo; o PDF salvo pode ser importado de volta (Importar → escolher o PDF) | cria e edita as próprias fichas; **Imprimir** idem |
| Ameaças | inimigos, encontros, rastreador de combate | — (escondido) |
| Bestiário | escolhe o que revelar e escreve notas para o grupo | vê só o que o mestre revelou |
| Combate | conduz em Ameaças → Combate; as cartas dos jogadores entram sozinhas | entra com a própria ficha e compra a própria carta a cada rodada; vê a ordem e é avisado na sua vez |
| Tabletop | transmite a tela do computador (Owlbear, Roll20, mapa…) | assiste ao vivo, de qualquer aparelho, com som e tela cheia; ao trocar de aba, continua numa janelinha flutuante (e em Picture-in-Picture, fora do navegador) |
| Mini-games | ✔ | ✔ |
| Módulos | cria os cenários | usa os módulos nas fichas |
| Regras | Livro de Regras completo | Livro de Regras completo |
| Campanha | convites, membros, renomear, apagar | ver o grupo, sair da campanha |

**Imagens:** retrato de cada personagem, imagem de cada item do inventário e banner da campanha. As imagens são comprimidas no próprio aparelho e guardadas no Firestore, então não precisam do Firebase Storage (que exige plano pago).

Tudo é salvo na conta e sincroniza entre aparelhos. Quando outra pessoa muda algo que está aberto na sua tela, aparece uma faixa "Recarregar".

---

## Passo a passo (uns 15 minutos)

### 1. Criar o projeto no Firebase
1. Entre em <https://console.firebase.google.com> com sua conta Google.
2. **Adicionar projeto** → dê um nome (ex.: `full-house-mesa`) → pode desligar o Google Analytics → **Criar**.

### 2. Ativar o login
1. Menu **Criação → Authentication → Vamos começar**.
2. Aba **Método de login**: ative **E-mail/senha** e **Google** (no Google, escolha seu e-mail de suporte e salve).

### 3. Criar o banco de dados
1. Menu **Criação → Firestore Database → Criar banco de dados**.
2. Local: `southamerica-east1 (São Paulo)`. Modo: **produção**.
3. Abra a aba **Regras**, apague tudo, cole o conteúdo do arquivo `firestore.rules` e clique em **Publicar**.

### 4. Pegar as chaves do site
1. Engrenagem ⚙ → **Configurações do projeto** → em "Seus apps", clique no ícone **Web `</>`**.
2. Dê um apelido (ex.: `mesa`) e registre. **Não** marque Firebase Hosting.
3. Copie os valores do `firebaseConfig` para o arquivo `firebase-config.js` (substituindo `COLE_AQUI` etc.).

> Essas chaves podem ficar públicas no GitHub. Quem protege os dados são as regras do passo 3.

### 5. Publicar no GitHub Pages
1. No GitHub, crie um repositório **público** (ex.: `full-house`).
2. **Add file → Upload files** → arraste **todos os arquivos desta pasta** (não a pasta em si) → **Commit changes**.
3. **Settings → Pages** → em "Branch", escolha `main` e `/ (root)` → **Save**.
4. Em 1–2 minutos o site estará em `https://SEU-USUARIO.github.io/full-house/`.

> No celular, o upload de vários arquivos pelo site do GitHub funciona melhor no modo "Versão para computador" do navegador.

### 6. Autorizar o endereço no Firebase
1. Firebase → **Authentication → Configurações → Domínios autorizados → Adicionar domínio**.
2. Adicione `SEU-USUARIO.github.io` (sem `https://` e sem o nome do repositório).

Sem isso, o "Entrar com Google" não funciona (o login por e-mail funciona).

### 7. Usar
1. Abra o site, crie sua conta e **Criar campanha**.
2. Na aba **Campanha**, copie o link de convite e mande para os jogadores.
3. Cada jogador abre o link, cria a conta e já cai dentro da campanha.

---

## Trazer os dados da Mesa antiga (do Claude)
As fichas, ameaças e módulos antigos ficaram salvos no navegador onde você usou a versão do Claude. Para trazer:
1. Na Mesa antiga, abra a ferramenta (Fichas, Ameaças ou Módulos) e use **Exportar**. Copie o texto.
2. No site novo, entre na campanha, abra a mesma ferramenta e use **Importar**.

Comece pelos **Módulos** (se tiver módulos próprios), depois Fichas e Ameaças.

## Atualizando para versões novas (imagens, combate)
1. Suba os arquivos novos no GitHub (substituindo os antigos).
2. **Publique as regras de novo:** cole o `firestore.rules` novo em Firestore → Regras → Publicar. Sem isso, imagens e cartas de Iniciativa dão "sem permissão".

**Combate:** dentro do site, ao iniciar um combate, a ferramenta não cria mais os PJs genéricos ("PJ 1", "PJ 2"). Cada jogador entra pela aba **Combate**, escolhe a ficha e compra a carta (ou escolhe a carta que tirou de um baralho de verdade). A cada nova rodada, cada um compra de novo. O número de PJs do encontro continua valendo para calcular os turnos dos chefes.

## Tabletop (transmissão de tela)
- O mestre precisa transmitir **do computador** (Chrome, Edge ou Firefox). Celular e tablet não permitem transmitir; os jogadores assistem de qualquer aparelho.
- Para ir com som, escolha uma **aba** do Chrome/Edge e marque "Compartilhar áudio da aba".
- O vídeo vai direto do seu computador para cada jogador (o Firebase só ajuda a conectar), então não gasta a cota grátis. Cada jogador consome um pouco do seu upload: com 4–5 jogadores, uma internet de 10 Mbps de upload dá conta.
- Se algum jogador ficar em "Conectando…" para sempre, a rede dele bloqueia conexões diretas (acontece em algumas redes de celular e de empresa). Aí é preciso um servidor TURN: o metered.ca tem um plano grátis; cole os dados em `firebase-config.js` (há um exemplo comentado lá).

## Bom saber
- **Uma aba por vez:** no mesmo navegador, use o site em uma aba só. Se abrir outra, ela pede para "Usar nesta aba".
- **Sem internet:** dá para continuar usando; o que mudar é enviado quando a conexão voltar.
- **Convite vazou?** Na aba Campanha, "Gerar link novo" invalida o antigo. Quem já entrou continua.
- **Imagens:** retratos ficam em até 600×750, itens em 320×320 e o banner em 1600×640. Cada imagem pesa uns 30–200 KB. Para o espaço grátis do Firestore (1 GB), dá para milhares delas.
- **Limites grátis do Firebase:** 50 mil leituras e 20 mil gravações por dia — sobra muito para uma mesa de amigos.
- **Atualizar o site:** troque os arquivos no repositório (Upload files de novo). O `firebase-config.js` precisa continuar com suas chaves.

## Arquivos
| Arquivo | O que é |
|---|---|
| `index.html`, `style.css`, `app.js` | a "casca": login, campanhas, bestiário, sincronização |
| `firebase-config.js` | suas chaves do Firebase (você preenche) |
| `firestore.rules` | regras de segurança (cole no Firebase) |
| `fichas.html`, `ameacas.html`, `modulos.html`, `minigames.html` | as ferramentas da Mesa, iguais às de antes |
| `livro.html` | o Livro de Regras |

As ferramentas continuam gravando no armazenamento do navegador, como antes; o `app.js` percebe cada gravação e envia só o que mudou para o Firebase.
