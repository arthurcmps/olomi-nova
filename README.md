# Olomi — documentação técnica e manual de manutenção

> Manual de referência para desenvolvimento, operação, suporte e manutenção.
> Leia este documento antes de alterar regras de negócio, integrações, banco de dados, autenticação ou infraestrutura.

## 1. Visão geral

Olomi é um e-commerce de artigos africanos e religiosos. O projeto reúne vitrine pública, autenticação de clientes, carrinho, checkout, painel administrativo e serviços de backend para processar pedidos, consultar frete, validar cupons e enviar notificações.

A aplicação não utiliza framework de frontend: as páginas são HTML, CSS e JavaScript ES Modules. A infraestrutura utiliza Firebase e integrações externas.

### Funcionalidades

- Catálogo público com categorias, pesquisa e paginação.
- Cadastro, login, recuperação de senha e área do cliente.
- Carrinho persistido no navegador.
- Cálculo de frete por CEP usando peso e dimensões cadastrados.
- Validação de cupons no backend.
- Checkout integrado ao Mercado Pago.
- Registro de pedidos e atualização de estoque.
- Painel administrativo para produtos, pedidos, clientes, cupons e indicadores.
- Atualização de métricas/CRM quando um pedido passa a pago.
- Notificações web de novos pedidos para administradores com token FCM registrado.

### Estado conhecido do projeto

Esta documentação descreve o código versionado no repositório no momento de sua elaboração. Ela não substitui a verificação do Firebase, das credenciais, dos painéis de integração ou do comportamento em produção.

- Cloud Functions ativas no código: **atualizarMetricas**, **notificarNovoPedido**, **createorder**, **calcularfrete** e **validarcupom**.
- O bloco **webhookpagamento** está comentado em **functions/index.js** e não é uma função ativa.
- Secrets declarados no código: **MERCADOPAGO_ACCESS_TOKEN** e **SUPERFRETE_TOKEN**.
- Firebase Project ID: **olomi-428be**.
- Firestore: localização **nam5**.
- Região das funções callable: **southamerica-east1**.
- O Firestore Web SDK usa long polling, configuração incluída para melhorar compatibilidade em ambientes como Safari/iPhone.

## 2. Tecnologias e arquitetura

| Camada | Tecnologia | Responsabilidade |
|---|---|---|
| Interface | HTML5 | Estrutura das páginas |
| Estilos | CSS3 | Layout, identidade visual e responsividade |
| Frontend | JavaScript ES Modules | Interações e chamadas aos serviços |
| SDK Web | Firebase Web SDK 10.12.3 | Auth, Firestore, Storage e Messaging |
| Banco | Cloud Firestore | Produtos, usuários, pedidos, cupons e configurações |
| Autenticação | Firebase Authentication | Login de clientes e administradores |
| Arquivos | Firebase Storage | Imagens dos produtos |
| Backend | Cloud Functions for Firebase, Node.js 24 | Regras de negócio e integrações |
| Pagamentos | Mercado Pago | Criação e processamento de pagamentos |
| Frete | SuperFrete | Cotação de serviços dos Correios |
| Notificações | Firebase Cloud Messaging | Notificações web administrativas |
| Hospedagem | Firebase Hosting | Publicação dos arquivos estáticos |

### Fluxo simplificado

~~~text
Navegador
  |-- HTML, CSS e JavaScript
  |-- Firebase Authentication
  |-- Cloud Firestore
  |-- Firebase Storage
  |
  |-- Cloud Functions
         |-- validarcupom
         |-- calcularfrete
         |-- createorder
         |      |-- valida produtos e estoque
         |      |-- valida cotação de frete
         |      |-- recalcula cupom e total
         |      |-- solicita pagamento ao Mercado Pago
         |      |-- grava pedido e atualiza estoque/cupom
         |-- atualizarMetricas
         |-- notificarNovoPedido
~~~

**Princípio de segurança:** o frontend solicita operações, mas não é a fonte confiável de preços, descontos, estoque, permissões ou totais. Esses dados precisam ser validados no backend.

## 3. Estrutura do repositório

~~~text
olomi-nova/
├── .firebaserc
├── .gitignore
├── firebase.json
├── firestore.rules
├── firestore.indexes.json
├── storage.rules
├── cors.json
├── package.json
├── package-lock.json
├── functions/
│   ├── index.js
│   ├── package.json
│   ├── package-lock.json
│   └── index.js.webhook-pendente
├── public/
│   ├── index.html
│   ├── admin.html
│   ├── login.html
│   ├── login-cliente.html
│   ├── cadastro.html
│   ├── carrinho.html
│   ├── produto.html
│   ├── minha-conta.html
│   ├── 404.html
│   ├── firebase-messaging-sw.js
│   ├── assets/
│   ├── css/
│   │   ├── style.css
│   │   ├── admin.css
│   │   ├── login.css
│   │   ├── cadastro.css
│   │   ├── carrinho.css
│   │   ├── produto.css
│   │   ├── minha-conta.css
│   │   └── 404.css
│   └── js/
│       ├── admin.js
│       ├── auth.js
│       ├── firebase.js
│       ├── notifications.js
│       ├── main.js
│       ├── catalogo.js
│       ├── produto.js
│       ├── carrinho.js
│       ├── minha-conta.js
│       ├── cliente-auth.js
│       ├── cliente-auth-cadastro.js
│       └── utils.js
└── README.md
~~~

### Arquivos de configuração

| Arquivo | Finalidade |
|---|---|
| **.firebaserc** | Define o projeto Firebase padrão |
| **firebase.json** | Configura Hosting, Firestore, Functions, Storage, emuladores e cabeçalhos HTTP |
| **firestore.rules** | Regras de acesso ao Firestore |
| **firestore.indexes.json** | Índices do Firestore; atualmente sem índices adicionais |
| **storage.rules** | Regras de acesso ao Firebase Storage |
| **cors.json** | Configuração CORS versionada para o bucket/serviço correspondente |
| **package.json** | Dependências da raiz; não contém os scripts das Cloud Functions |
| **functions/package.json** | Dependências, versão Node e scripts do backend |

### Páginas HTML

| Página | Responsabilidade | Módulos principais |
|---|---|---|
| **index.html** | Página inicial e catálogo | main.js, catalogo.js |
| **produto.html** | Detalhes de produto | main.js, produto.js |
| **carrinho.html** | Carrinho, frete, cupom e checkout | main.js, carrinho.js |
| **login-cliente.html** | Login de cliente | cliente-auth.js |
| **cadastro.html** | Cadastro e endereço | cliente-auth-cadastro.js |
| **minha-conta.html** | Perfil e histórico | main.js, minha-conta.js |
| **login.html** | Login administrativo | auth.js |
| **admin.html** | Painel administrativo | admin.js |
| **404.html** | Página de rota não encontrada | CSS próprio |

Uma página pode carregar mais de um módulo. Antes de renomear/remover um script, procure referências no HTML e imports de outros módulos.

### Módulos JavaScript

| Arquivo | Responsabilidade |
|---|---|
| **firebase.js** | Inicializa Firebase e exporta app, db, auth, storage e messaging |
| **utils.js** | Funções compartilhadas, formatação monetária, escape HTML, toasts e armazenamento do carrinho |
| **main.js** | Componentes compartilhados, cabeçalho/rodapé, tema e estado visual |
| **catalogo.js** | Consulta, filtros, categorias, paginação e renderização |
| **produto.js** | Carrega detalhes e controla interações da página de produto |
| **carrinho.js** | Carrinho, frete, cupom, Mercado Pago e chamada para criar pedido |
| **cliente-auth.js** | Login e recuperação de senha do cliente |
| **cliente-auth-cadastro.js** | Cadastro, validação e preenchimento de endereço |
| **minha-conta.js** | Perfil, endereço e histórico de pedidos |
| **auth.js** | Login administrativo e verificação de role |
| **admin.js** | Dashboard, produtos, pedidos, clientes, cupons e navegação |
| **notifications.js** | Permissão, token FCM e notificações em primeiro plano |

### CSS

- **style.css:** estilos compartilhados e vitrine.
- **admin.css:** painel e responsividade.
- **carrinho.css:** carrinho e checkout.
- **produto.css:** detalhes do produto.
- **login.css:** telas de login.
- **cadastro.css:** cadastro do cliente.
- **minha-conta.css:** área do cliente.
- **404.css:** página de erro.

Prefira alterar o CSS da área correspondente. Altere **style.css** quando a regra for realmente compartilhada.

## 4. Ambiente de desenvolvimento

### Requisitos

- Git.
- Node.js compatível com Node 24 para as Cloud Functions.
- npm.
- Firebase CLI.
- Acesso autorizado ao projeto Firebase **olomi-428be**.
- Credenciais de desenvolvimento Mercado Pago e SuperFrete para testar integrações reais.
- Editor de código.

A versão Node declarada em **functions/package.json** é 24. Mantenha o ambiente local compatível.

### Clonar o projeto

No PowerShell:

~~~powershell
Set-Location "C:\Users\Public\Documents\Projetos"
git clone https://github.com/arthurcmps/olomi-nova.git
Set-Location ".\olomi-nova"
~~~

Se já estiver clonado:

~~~powershell
Set-Location "C:\Users\Public\Documents\Projetos\olomi-nova"
git status
git pull origin main
~~~

Confira alterações locais antes de atualizar. Não use **git reset --hard**, **git clean** ou comandos destrutivos sem entender o que será perdido.

### Instalar dependências

As dependências efetivamente utilizadas pelo backend estão em **functions/package.json**.

~~~powershell
npm.cmd --prefix .\functions ci
~~~

Para instalar/atualizar dependências intencionalmente:

~~~powershell
npm.cmd --prefix .\functions install
~~~

Preserve **functions/package-lock.json**. Não regenere o lockfile sem necessidade.

### Firebase CLI

~~~powershell
firebase.cmd --version
firebase.cmd login
firebase.cmd use
~~~

O **.firebaserc** define **olomi-428be** como projeto padrão. Confirme sempre o projeto ativo antes de qualquer deploy.

No Windows, **npm.cmd** e **firebase.cmd** podem evitar bloqueios do PowerShell relacionados a scripts .ps1.

### Execução local

O Hosting publica a pasta **public**. A forma recomendada de testar a configuração é pelo emulador:

~~~powershell
firebase.cmd emulators:start --only hosting
~~~

Porta configurada: **5000**. Endereço local esperado: **http://127.0.0.1:5000**.

Para iniciar Authentication, Firestore e Hosting:

~~~powershell
firebase.cmd emulators:start --only auth,firestore,hosting
~~~

Portas declaradas no firebase.json:

| Serviço | Porta |
|---|---:|
| Authentication Emulator | 9099 |
| Firestore Emulator | 8080 |
| Hosting Emulator | 5000 |
| Functions Emulator | Porta padrão do Firebase CLI quando iniciado |

**Atenção:** iniciar os emuladores não conecta automaticamente todos os módulos do frontend a eles. Verifique se cada serviço Firebase foi configurado para usar os emuladores antes de testar. Não misture dados de produção e dados locais. Evite abrir arquivos com file://; utilize HTTP local.

### Caminho do Service Worker

O arquivo está em **public/firebase-messaging-sw.js**. Em produção, o Hosting publica public na raiz do domínio, portanto o caminho público esperado é **/firebase-messaging-sw.js**.

Se um servidor local estiver servindo a raiz do repositório em vez da pasta public, o endereço poderá retornar 404. Corrija a raiz do servidor local. Não altere o caminho de produção sem verificar escopo e testar notificações.

## 5. Firebase e infraestrutura

### Identificadores

| Configuração | Valor |
|---|---|
| Firebase Project ID | olomi-428be |
| Região das funções callable | southamerica-east1 |
| Localização do Firestore | nam5 |
| Pasta pública do Hosting | public |
| Pasta das Cloud Functions | functions |

A configuração Web está em **public/js/firebase.js**. O Service Worker inicializa o mesmo projeto em **public/firebase-messaging-sw.js**. A configuração Web contém identificadores públicos; ela não substitui secrets privados nem dispensa regras de segurança.

### Serviços utilizados

**Authentication:** autentica clientes e administradores. O login administrativo também verifica **roles/{uid}**. Estar autenticado não significa ter permissão administrativa.

**Cloud Firestore:** armazena catálogo, usuários, pedidos, cupons, permissões, métricas e tokens de notificação. Regras em **firestore.rules**.

**Cloud Storage:** armazena imagens de produtos. Regras em **storage.rules**.

**Cloud Functions:** executa operações confiáveis no servidor e utiliza Secret Manager para tokens privados.

**Firebase Hosting:** publica os arquivos de **public** e aplica cabeçalhos de cache.

### Cache do Hosting

O **firebase.json** define:
- CSS, JavaScript, imagens e SVG: **Cache-Control: public, max-age=2592000**.
- HTML: **Cache-Control: no-cache, no-store, must-revalidate**.

Arquivos estáticos podem permanecer em cache por até 30 dias. Ao alterar CSS/JS, atualize o parâmetro de versão nas referências HTML quando necessário, por exemplo **style.css?v=...**.

## 6. Modelo de dados do Firestore

Os nomes de coleções e campos são contratos entre frontend, backend e regras. Alterações precisam ser coordenadas.

### products

Catálogo público. Campos utilizados:

| Campo | Descrição |
|---|---|
| name | Nome |
| description | Descrição |
| category | Categoria |
| price | Preço normal |
| promotionalPrice | Preço promocional |
| stock | Quantidade disponível |
| weight | Peso para frete |
| height | Altura |
| width | Largura |
| length | Comprimento |
| imageUrls | URLs das imagens |

Peso e dimensões são necessários para cotação de frete. Um produto pode aparecer no catálogo mesmo com dados físicos incompletos, mas o cálculo exige valores válidos.

Ao alterar o cadastro, revise **admin.js**, **catalogo.js**, **produto.js**, **carrinho.js** e **functions/index.js**.

### users/{uid}

Perfil do cliente autenticado. O documento é identificado pelo UID do Firebase Authentication.

Campos utilizados incluem **name**, **phone**, **email** e os campos de endereço **address.cep**, **address.street**, **address.number**, **address.complement**, **address.neighborhood**, **address.city** e **address.state**.

Ao alterar o formato do endereço, revise cadastro, checkout e Minha Conta.

### roles/{uid}

Define privilégios administrativos. A verificação principal é **roles/{uid}.admin == true**.

A existência de uma conta no Authentication não concede acesso administrativo.

Para conceder acesso:
1. Identifique o UID correto no Authentication.
2. Confirme a identidade do usuário.
3. Crie/atualize **roles/{uid}** com **admin: true**.
4. Teste login e acesso ao painel.

Nunca conceda privilégios apenas por conhecer o e-mail da pessoa.

### orders/{orderId}

Registro do pedido. Campos gravados por **createorder** incluem:

| Campo | Descrição |
|---|---|
| userId | UID do cliente |
| items | Itens e dados registrados no momento da compra |
| subtotal | Soma dos itens |
| desconto | Desconto aplicado |
| cupomUsado | Código ou null |
| shipping.method | Serviço escolhido |
| shipping.cost | Valor do frete |
| total | Total final |
| customer | Dados de contato e entrega |
| status | Estado do pedido |
| paymentId | Identificador no Mercado Pago |
| createdAt | Data de criação |

O histórico deve preservar os valores da compra. Não recalcule pedidos antigos com preços atuais do catálogo.

#### Estados do pedido

| Estado | Significado |
|---|---|
| pending | Pagamento não confirmado |
| paid | Pagamento aprovado |
| shipped | Pedido enviado |
| cancelled | Pedido cancelado |

Transições administrativas presentes:
- pending → cancelled
- paid → shipped
- paid → cancelled
- shipped e cancelled não possuem novas transições administrativas no fluxo atual.

**Regra fundamental:** o administrador não deve marcar manualmente um pedido como paid. A confirmação precisa vir do backend após validação confiável do Mercado Pago. O painel e as regras impedem a transição administrativa de pending para paid.

### coupons/{CODIGO}

Armazena regras de cupom. O código é normalizado para maiúsculas.

| Campo | Descrição |
|---|---|
| tipo | fixo ou percentual |
| valor | Valor fixo ou percentual |
| valorMinimo | Subtotal mínimo |
| limiteUso | Quantidade máxima de utilizações |
| usado | Quantidade de utilizações |
| ativo | Indica se está ativo |

**validarcupom** busca produtos e calcula subtotal usando preços reais. **createorder** repete a validação no momento da compra, pois o cupom pode ser desativado ou atingir o limite entre a prévia e a finalização.

### shippingQuotes/{quoteId}

Armazena temporariamente a cotação criada por **calcularfrete**. Possui validade e está vinculada aos itens/quantidades cotados.

**createorder** verifica existência, validade, correspondência do carrinho, opção selecionada e valor armazenado. As regras bloqueiam acesso direto do cliente; o backend utiliza Admin SDK.

### notificationTokens/{token}

Armazena tokens FCM:
- **uid:** usuário associado.
- **token:** token FCM.
- **platform:** atualmente web.
- **userAgent:** navegador/dispositivo.
- **createdAt** e **updatedAt:** datas de registro.

O token é o ID do documento. As regras restringem gerenciamento ao administrador associado ao UID.

### customers/{email}

Registro administrativo de CRM, identificado pelo e-mail em letras minúsculas. **atualizarMetricas** atualiza nome, e-mail, telefone, LTV, quantidade de pedidos e data do último pedido quando o pedido passa a paid.

### system/dashboard_stats

Documento de indicadores. **atualizarMetricas** incrementa **faturamentoTotal** e **pedidosPagos**. Não altere os nomes sem atualizar o painel.

### settings

Armazena configurações públicas da loja usadas para personalização visual, como tema e elementos promocionais. Leitura pública e gravação restrita a administradores. Documente novos campos, valores padrão e módulos consumidores.

## 7. Backend: Cloud Functions

Arquivo principal: **functions/index.js**. O backend utiliza Firebase Functions v2, Firebase Admin SDK, Axios e SDK Node do Mercado Pago. Node declarado: 24.

### validarcupom

**Tipo:** callable.

Fluxo:
1. Exige usuário autenticado.
2. Recebe código e itens/quantidades.
3. Normaliza e valida os dados.
4. Busca produtos em products.
5. Recalcula subtotal com preços do Firestore.
6. Busca cupom em coupons.
7. Verifica existência, status ativo, limite de uso e valor mínimo.
8. Calcula desconto fixo ou percentual.
9. Impede desconto maior que subtotal.
10. Retorna dados para a interface.

A resposta é uma prévia. **createorder** recalcula tudo antes de gravar o pedido.

### calcularfrete

**Tipo:** callable. **Secret:** SUPERFRETE_TOKEN.

Fluxo:
1. Exige autenticação.
2. Valida CEP.
3. Valida itens e quantidades.
4. Busca produtos no Firestore.
5. Obtém preço, peso e dimensões do cadastro real.
6. Monta a cubagem e aplica limites mínimos da integração.
7. Consulta a API SuperFrete.
8. Salva cotação em shippingQuotes.
9. Retorna opções e identificador.

O frontend apresenta as opções de Correios retornadas. Se falhar, verifique cadastro físico, CEP, secret, resposta da API e logs. Não corrija erro de frete alterando preço no frontend.

### createorder

**Tipo:** callable. **Secret:** MERCADOPAGO_ACCESS_TOKEN.

É a função mais sensível do sistema. Alterações exigem regressão de checkout, pagamento, estoque, cupons e pedidos.

Fluxo:
1. Exige autenticação.
2. Recebe itens, cliente, frete, cupom e pagamento.
3. Exige identificador e opção de cotação.
4. Cria referência de pedido.
5. Busca produtos no Firestore.
6. Valida existência, preço e estoque.
7. Calcula subtotal com preços do banco.
8. Confere cotação salva, validade e composição do carrinho.
9. Localiza opção de entrega.
10. Revalida cupom e desconto.
11. Calcula total no backend.
12. Cria pagamento no Mercado Pago.
13. Usa ID do pedido como chave de idempotência.
14. Atualiza estoque e contador do cupom.
15. Grava pedido em orders.
16. Retorna resultado ao frontend.

Cuidados:
- Não confie em preço, desconto ou estoque enviados pelo navegador.
- Não aceite frete sem validar cotação salva.
- Não permita que frontend escolha paid.
- Não remova a chave de idempotência sem avaliar pagamentos duplicados.
- Não altere a ordem das operações sem analisar consistência entre pagamento externo e Firestore.
- Teste pagamento recusado, estoque insuficiente, cupom inválido e cotação expirada.

**Atenção arquitetural:** a chamada ao Mercado Pago ocorre durante a rotina transacional que também prepara gravações no Firestore. Como a integração externa e o Firestore são serviços diferentes, não existe transação distribuída entre eles. Uma refatoração precisa considerar repetição da transação, idempotência, pagamento aprovado sem gravação local e reconciliação.

### atualizarMetricas

**Tipo:** gatilho Firestore onDocumentWritten em orders/{orderId}.

Compara dados anteriores e atuais. Atua quando o status atual é paid e o anterior ainda não era paid. Incrementa faturamento e pedidos pagos; atualiza/cria cliente no CRM quando há e-mail.

Se status, total ou cliente forem alterados, revise esta função junto com createorder e o painel.

### notificarNovoPedido

**Tipo:** gatilho Firestore onDocumentCreated em orders/{orderId}.

Fluxo:
1. Recebe criação do pedido.
2. Busca tokens em notificationTokens.
3. Identifica UIDs associados.
4. Consulta roles/{uid} e mantém administradores.
5. Envia via Firebase Admin Messaging.
6. Divide envios em grupos de até 500 tokens.
7. Remove tokens inválidos.
8. Registra sucesso e falhas.

Falhas de notificação são capturadas. A notificação não deve invalidar a criação do pedido.

### webhookpagamento — não ativo

Existe um bloco de código de webhook, mas está comentado e não é exportado como função ativa.

- Não conte com esse webhook para atualizar pedidos.
- Não considere que pagamentos pendentes serão confirmados automaticamente por esse endpoint.
- Antes de ativar, revise validação da origem, consulta direta à API Mercado Pago, idempotência, estados aceitos e atualização segura do pedido.
- Configure URL e eventos no painel Mercado Pago somente depois de publicar e testar.
- Teste PIX pendente, aprovado, recusado, cancelado e notificações repetidas.

Atualmente, **createorder** define status inicial paid quando a resposta síncrona do Mercado Pago vem como approved; nos demais casos, registra pending. Isso não substitui webhook para eventos posteriores.

## 8. Frontend e fluxos de negócio

### Catálogo

**catalogo.js** consulta products, carrega categorias, aplica pesquisa/filtros, pagina resultados, renderiza cards e adiciona produtos ao carrinho. Considera preço promocional válido e impede adicionar mais unidades que o estoque conhecido na interface. A validação definitiva ocorre em createorder.

### Carrinho e checkout

O estado compartilhado é gerenciado por **cartStore**, em **utils.js**.

O carrinho mantém itens no armazenamento local do navegador, atualiza quantidades, remove itens, apresenta subtotal, solicita frete, valida cupom, atualiza total visual, renderiza o Payment Brick e chama createorder.

Quando o carrinho muda, a cotação selecionada é descartada e precisa ser refeita. Isso evita usar cotação de outra composição de produtos.

**O total do navegador não é definitivo.** O backend recalcula o valor.

### Cadastro e autenticação

- **cliente-auth-cadastro.js:** cria conta e grava perfil.
- **cliente-auth.js:** autentica e permite recuperação de senha.
- **minha-conta.js:** carrega/atualiza perfil e endereço e apresenta pedidos.
- **auth.js:** autentica administradores e verifica role.

### Painel administrativo

O painel está concentrado em **public/js/admin.js**.

| Área | Responsabilidades |
|---|---|
| Dashboard | Indicadores, resumo e pedidos recentes |
| Produtos | Criar, editar, excluir, imagens, estoque e frete |
| Pedidos | Listagem, busca, detalhes e transições |
| Clientes | Listagem, pesquisa e detalhes |
| Cupons | Criar, editar, ativar/desativar e excluir |
| Navegação | Menu, seções e logout |
| Notificações | Ativação e mensagens em primeiro plano |

Produtos, pedidos e clientes utilizam listeners em tempo real do Firestore. Ao alterar gravações, confira atualização dos listeners e renderização.

### Imagens

O painel envia imagens ao Firebase Storage. A regra permite gravação por administradores no caminho de produtos, com tamanho inferior a 10 MB e MIME type de imagem.

Teste upload simples/múltiplo, edição, seleção da imagem principal, exclusão de imagem, exclusão de produto e exibição na vitrine.

## 9. Segurança e permissões

Arquivos principais: **firestore.rules**, **storage.rules** e **functions/index.js**.

### Princípios obrigatórios

1. Não guardar tokens privados no frontend.
2. Validar permissões administrativas.
3. Permitir ao cliente acessar apenas os próprios dados, salvo privilégios administrativos.
4. Validar preço, estoque, cupom, frete e total no backend.
5. Atualizar regras quando a estrutura mudar.
6. Não versionar .env, tokens ou credenciais privadas.
7. Não desativar regras para facilitar testes.

### Resumo das regras Firestore

| Coleção | Leitura | Escrita |
|---|---|---|
| products | Pública | Administrador |
| settings | Pública | Administrador |
| coupons | Administrador | Administrador |
| orders | Dono do pedido ou administrador | Administrador, respeitando transições |
| users/{uid} | Próprio usuário ou administrador | Próprio usuário ou administrador |
| roles/{uid} | Administrador ou próprio usuário | Administrador; usuário pode gravar o próprio documento sem incluir admin |
| customers | Administrador | Administrador |
| system | Administrador | Administrador |
| shippingQuotes | Bloqueada para clientes | Bloqueada para clientes |
| notificationTokens | Administrador associado ao token | Administrador associado ao token |

O Admin SDK das Cloud Functions opera no backend e não depende das permissões concedidas ao cliente pelas regras. Validações de autorização e negócio também precisam existir nas funções.

### Regras Storage

- Leitura de arquivos é pública.
- Upload em products/{productId}/{fileName} exige administrador.
- Upload exige arquivo menor que 10 MB.
- MIME type deve corresponder a imagem.
- Exclusão de imagem de produto exige administrador.
- Escritas em outros caminhos são bloqueadas.

### Secrets

Secrets declarados:

| Secret | Utilização |
|---|---|
| MERCADOPAGO_ACCESS_TOKEN | Access Token privado usado por createorder |
| SUPERFRETE_TOKEN | Token privado usado por calcularfrete |

Criar/atualizar:

~~~powershell
firebase.cmd functions:secrets:set MERCADOPAGO_ACCESS_TOKEN
firebase.cmd functions:secrets:set SUPERFRETE_TOKEN
~~~

O terminal solicita o valor. Não escreva tokens no código, README, mensagens, commits ou arquivos versionados. Depois de criar/atualizar um secret, publique novamente as funções que o utilizam.

O webhook está comentado; não crie ou considere obrigatório um secret de webhook sem implementar e ativar o fluxo.

### Chaves públicas e privadas

- Configuração Web do Firebase é disponibilizada ao navegador; a proteção depende também das regras e controles Firebase.
- Public Key do Mercado Pago é usada no frontend.
- Access Token Mercado Pago é privado e fica no Secret Manager.
- Token SuperFrete é privado e fica no Secret Manager.
- Chave VAPID FCM faz parte da configuração push web e não substitui autorização.

## 10. Integrações externas

### Mercado Pago

- SDK JavaScript no checkout.
- Public Key no frontend.
- SDK Node no backend.
- Access Token como secret.
- Criação de pagamento em createorder.
- ID do pagamento salvo no pedido.

O frontend utiliza Payment Brick e envia dados ao backend. O backend monta a solicitação e calcula o valor final.

Não altere a Public Key sem confirmar ambiente de teste/produção. Nunca use Access Token no navegador.

**Ponto pendente:** o webhook de atualização posterior está comentado. O ciclo de confirmação automática de pagamentos pendentes precisa ser tratado antes de considerar completa essa parte da integração.

### SuperFrete e Correios

O frontend solicita cotação por calcularfrete. A função usa token privado e dados físicos dos produtos no Firestore.

Se a cotação não aparecer:
1. Verifique autenticação.
2. Verifique CEP.
3. Verifique existência dos produtos.
4. Confira peso e dimensões.
5. Confira SUPERFRETE_TOKEN.
6. Consulte logs da função.
7. Verifique a API externa.

### Firebase Cloud Messaging

Arquivos envolvidos:
- public/js/notifications.js
- public/firebase-messaging-sw.js
- public/js/firebase.js
- functions/index.js
- firestore.rules

O administrador precisa estar autenticado, conceder permissão e registrar token FCM. O token é associado ao UID. O gatilho notificarNovoPedido verifica novamente a role antes do envio.

A notificação em segundo plano é tratada pelo Service Worker. O clique tenta abrir o painel e, quando há orderId, acrescenta esse identificador à URL.

Disponibilidade depende de navegador, dispositivo, permissão, contexto seguro e configuração Firebase. Teste nos dispositivos usados pelos responsáveis.

## 11. Testes e validação

Não publique uma alteração apenas porque a página abriu. Teste o fluxo afetado e os fluxos dependentes.

### Verificações básicas

~~~powershell
# Validar sintaxe do backend
node --check ".\functions\index.js"

# Conferir dependências
npm.cmd --prefix .\functions ls --depth=0

# Conferir alterações
git status
git diff --check
~~~

**node --check** verifica sintaxe, mas não comprova funcionamento em produção.

### Catálogo

- [ ] Página inicial abre sem erros no console.
- [ ] Produtos são carregados.
- [ ] Categorias aparecem.
- [ ] Pesquisa e filtros funcionam.
- [ ] Paginação/carregamento adicional funciona.
- [ ] Preço promocional aparece corretamente.
- [ ] Produto sem estoque não pode ser adicionado.
- [ ] Página de detalhes abre.
- [ ] Imagens funcionam em desktop e celular.

### Cliente

- [ ] Cadastro.
- [ ] Validação de campos obrigatórios.
- [ ] Consulta/preenchimento de CEP.
- [ ] Login e logout.
- [ ] Recuperação de senha.
- [ ] Atualização de dados pessoais.
- [ ] Atualização de endereço.
- [ ] Histórico de pedidos.

### Carrinho e checkout

- [ ] Adicionar produto.
- [ ] Aumentar/diminuir quantidade.
- [ ] Remover produto.
- [ ] Atualizar página e confirmar persistência.
- [ ] Consultar frete com CEP válido.
- [ ] Tratar CEP inválido.
- [ ] Selecionar frete.
- [ ] Alterar carrinho e confirmar descarte da cotação anterior.
- [ ] Aplicar cupom válido.
- [ ] Rejeitar cupom inexistente, inativo ou fora das regras.
- [ ] Testar valor mínimo e limite de uso.
- [ ] Conferir subtotal, desconto, frete e total.
- [ ] Testar pagamento no ambiente apropriado.
- [ ] Confirmar criação do pedido.
- [ ] Confirmar baixa de estoque.
- [ ] Confirmar incremento de uso do cupom.
- [ ] Confirmar que falha de pagamento não gera pedido inconsistente.

Não realize pagamento real sem autorização e sem confirmar ambiente e valores.

### Painel administrativo

- [ ] Login administrativo.
- [ ] Usuário sem role não acessa o painel.
- [ ] Dashboard carrega.
- [ ] Produtos podem ser criados, editados e excluídos.
- [ ] Upload, seleção e remoção de imagens funcionam.
- [ ] Estoque e dimensões são persistidos.
- [ ] Pedidos aparecem em tempo real.
- [ ] Detalhes exibem valores registrados.
- [ ] Transições permitidas funcionam.
- [ ] Pedido pendente não pode ser marcado como pago pelo painel.
- [ ] Clientes e detalhes são carregados.
- [ ] Cupons podem ser criados, editados, ativados/desativados e excluídos.
- [ ] Logout encerra sessão.
- [ ] Layout funciona em desktop e celular.

### Notificações

- [ ] Service Worker carrega sem 404.
- [ ] Navegador suporta notificações.
- [ ] Permissão é solicitada por ação do administrador.
- [ ] Token FCM é obtido.
- [ ] Token é salvo em notificationTokens.
- [ ] Usuário do token possui admin: true.
- [ ] Novo pedido aciona a função.
- [ ] Notificação aparece com painel aberto.
- [ ] Notificação aparece em segundo plano quando suportado.
- [ ] Clique abre painel e direciona ao pedido.
- [ ] Token inválido é removido.

## 12. Deploy e publicação

### Antes de publicar

1. Confirme branch e estado do Git.
2. Revise alterações.
3. Execute verificações de sintaxe.
4. Teste localmente o fluxo afetado.
5. Confirme projeto Firebase ativo.
6. Confirme secrets necessários.
7. Revise regras relacionadas.
8. Avalie impacto sobre pedidos em andamento.

### Deploy específico

Cloud Functions:

~~~powershell
firebase.cmd deploy --only functions
~~~

Regras Firestore:

~~~powershell
firebase.cmd deploy --only firestore:rules
~~~

Regras Storage:

~~~powershell
firebase.cmd deploy --only storage
~~~

Hosting:

~~~powershell
firebase.cmd deploy --only hosting
~~~

Deploy combinado:

~~~powershell
firebase.cmd deploy --only functions,firestore:rules,storage,hosting
~~~

Prefira deploy específico quando a alteração estiver limitada a uma camada. Isso reduz o impacto e facilita identificar a origem de problemas.

### Logs

~~~powershell
firebase.cmd functions:log
~~~

Também é possível consultar logs no Google Cloud Console, selecionando projeto e função. Antes de compartilhar logs, remova e-mails, telefones, endereços, UIDs, tokens e dados sensíveis.

## 13. Procedimentos para futuras manutenções

### Alterar um campo de produto

Antes:
1. Identifique onde o campo é criado no formulário administrativo.
2. Identifique onde é salvo em admin.js.
3. Identifique onde é lido no catálogo e página de detalhes.
4. Verifique se é usado no carrinho.
5. Verifique dependências no backend.
6. Revise regras, filtros e consultas.
7. Considere documentos antigos sem o novo campo.

Depois:
1. Teste criação.
2. Teste edição de produto antigo.
3. Teste catálogo e detalhes.
4. Teste carrinho e checkout.
5. Teste frete se o campo envolver peso/dimensão.

### Alterar preço ou desconto

Revise em conjunto:
- public/js/catalogo.js
- public/js/carrinho.js
- public/js/admin.js
- functions/index.js
- products
- coupons
- orders

O frontend apresenta valores; o backend calcula e valida o valor definitivo. Mantenha regras coerentes de preço promocional e arredondamento.

### Alterar fluxo de pedido

Revise:
- createorder
- orders
- atualizarMetricas
- notificarNovoPedido
- regras de orders em firestore.rules
- painel de pedidos em admin.js
- histórico em minha-conta.js

Não altere status sem revisar transições e permissões.

### Alterar status

Status é contrato entre backend, painel, histórico e regras.

Ao adicionar estado:
1. Defina significado e momento da transição.
2. Atualize mapa de estados do painel.
3. Atualize transições permitidas.
4. Atualize firestore.rules.
5. Atualize rótulos e estilos.
6. Atualize histórico do cliente.
7. Atualize gatilhos/métricas se necessário.
8. Teste transições válidas e inválidas.

Nunca crie opção visual sem validação de segurança correspondente.

### Alterar autenticação ou permissões

Revise auth.js, cliente-auth.js, cliente-auth-cadastro.js, admin.js, firestore.rules e storage.rules.

Teste usuário não autenticado, cliente, administrador, conta sem role e tentativa de ler/alterar documento de outro usuário.

### Alterar layout

- Use CSS específico da página.
- Preserve IDs usados pelo JavaScript.
- Não remova IDs sem procurar referências.
- Teste telas pequenas, médias e desktop.
- Verifique tabelas, modais, formulários e textos longos.
- Confirme que não surgiu rolagem horizontal indevida.

### Atualizar dependências

1. Identifique se a dependência pertence à raiz ou a functions.
2. Confira compatibilidade com Node 24 e Firebase Functions.
3. Atualize intencionalmente.
4. Atualize lockfile.
5. Execute instalação limpa.
6. Execute node --check.
7. Teste funções afetadas.
8. Revise breaking changes e alertas de segurança.

Não atualize o SDK Firebase do navegador sem revisar imports CDN e Service Worker, que precisam manter versões compatíveis.

## 14. Diagnóstico de problemas comuns

### Produtos não aparecem
- Verifique console do navegador.
- Verifique leitura de products.
- Verifique inicialização de firebase.js.
- Verifique consultas/paginação em catalogo.js.
- Confira estrutura dos documentos.
- Confirme versão publicada.

### Painel administrativo não abre
- Verifique usuário autenticado.
- Verifique roles/{uid} e admin: true.
- Verifique erros de leitura.
- Verifique imports de admin.js.
- Confira IDs esperados em admin.html.

Não resolva erro de autorização liberando leitura/escrita pública.

### Frete não é calculado
- Verifique CEP.
- Verifique existência dos produtos.
- Confira peso e dimensões maiores que zero.
- Confira SUPERFRETE_TOKEN.
- Consulte resposta da API e logs de calcularfrete.

### Cupom é recusado
- Confira código normalizado.
- Confira documento em coupons.
- Confira ativo, tipo, valor, valorMinimo, limiteUso e usado.
- Confira subtotal calculado pelos preços do Firestore.

createorder faz nova validação. Um cupom pode ser aprovado na prévia e recusado na finalização se as condições mudarem.

### Pagamento falha
- Verifique Public Key no frontend.
- Verifique MERCADOPAGO_ACCESS_TOKEN.
- Confirme ambiente de teste/produção.
- Verifique dados do Payment Brick.
- Consulte logs de createorder.
- Verifique resposta Mercado Pago e gravação do pedido.

Não repita pagamentos indiscriminadamente antes de verificar se a solicitação anterior foi aceita.

### Pedido criado, mas status não mudou
- Verifique status em orders.
- Verifique resposta do pagamento.
- Verifique se permaneceu pending.
- Verifique se webhook foi implementado, publicado e configurado.

No código atual, webhookpagamento está comentado. A ausência de atualização posterior de pagamento pendente pode estar relacionada à falta desse fluxo ativo.

### Dashboard ou CRM não atualiza
- Confirme se pedido passou para paid.
- Consulte logs de atualizarMetricas.
- Confira total e customer.email.
- Confira system/dashboard_stats.
- Confira customers/{email}.

### Notificação não aparece
- Verifique permissão do navegador.
- Verifique suporte a Service Worker.
- Verifique /firebase-messaging-sw.js.
- Verifique HTTPS ou localhost.
- Confira token em notificationTokens.
- Confira role administrativa do UID.
- Consulte logs de notificarNovoPedido.
- Verifique compatibilidade do dispositivo.

404 de favicon pode afetar o ícone, mas é diferente de falha no registro do Service Worker.

### CSS/JS alterado não aparece
- Confirme publicação do arquivo.
- Confira referência no HTML.
- Atualize parâmetro de versão quando necessário.
- Verifique cache.
- Confirme domínio e ambiente.

## 15. Boas práticas de manutenção

### Antes de editar
- Leia a função completa e seus pontos de chamada.
- Identifique entradas, saídas e dependências.
- Procure os mesmos campos no frontend, backend e regras.
- Verifique impacto em pedidos existentes.
- Faça alterações pequenas e isoladas.
- Evite refatorar módulos grandes durante correção pontual.

### Durante a alteração
- Preserve IDs e contratos do HTML.
- Preserve nomes de campos Firestore, salvo migração planejada.
- Não implemente segurança somente no frontend.
- Não remova validações do backend.
- Não exponha dados pessoais nos logs.
- Não registre tokens completos no console.
- Não altere regras de produção para facilitar teste local.

### Depois da alteração
- Revise diff.
- Execute validação de sintaxe.
- Teste fluxo alterado e um fluxo dependente.
- Verifique logs e console.
- Atualize documentação estrutural.
- Registre commit com mensagem objetiva.

### Convenção sugerida de commits

~~~text
feat: adiciona recurso
fix: corrige comportamento
docs: atualiza documentação
style: ajusta interface sem alterar regra de negócio
refactor: reorganiza código sem alterar comportamento
security: reforça validações ou permissões
chore: manutenção de dependências ou configuração
~~~

### Mudanças de alto risco

Exigem revisão cuidadosa:
- functions/index.js
- firestore.rules
- storage.rules
- createorder
- cálculo de preço, frete e desconto
- transições de status
- autenticação e roles
- secrets e integrações externas
- estrutura de orders
- exclusão de produtos e imagens

Faça backup ou confirme preservação dos dados antes de operações destrutivas.

## 16. Checklist de publicação

- [ ] Branch correta e sincronizada.
- [ ] Nenhuma alteração local importante foi perdida.
- [ ] Diff revisado.
- [ ] Nenhum token ou dado sensível incluído.
- [ ] Sintaxe do backend validada.
- [ ] Dependências conferidas.
- [ ] Testes do fluxo alterado concluídos.
- [ ] Testes dos fluxos dependentes concluídos.
- [ ] Regras revisadas quando houve mudança de dados/permissões.
- [ ] Secrets necessários disponíveis.
- [ ] Projeto Firebase confirmado.
- [ ] Deploy somente dos serviços necessários.
- [ ] Verificação pós-deploy concluída.
- [ ] Documentação atualizada.

## 17. Pendências e validações operacionais

Esta seção evita que alguém assuma que uma integração está concluída apenas porque existe código relacionado.

1. **Webhook Mercado Pago:** webhookpagamento está comentado e não está ativo. Implementar, revisar e testar atualização posterior de pagamentos pendentes.
2. **Notificações em dispositivos reais:** validar nos dispositivos/navegadores dos administradores permissão, registro do token e abertura do pedido.
3. **Ambientes de pagamento:** confirmar quais credenciais e chaves correspondem a teste e produção.
4. **Integrações externas:** confirmar nos painéis Mercado Pago e SuperFrete credenciais, permissões e configurações.
5. **Emuladores:** validar conexão de cada módulo aos emuladores antes de afirmar que o ambiente local está isolado da produção.
6. **Backup e restauração:** manter procedimento operacional de exportação e recuperação de Firestore e Storage. Versionamento do código não é backup dos dados dos clientes.

Atualize a lista quando uma pendência for concluída e validada.

## 18. Referências oficiais

- [Firebase Documentation](https://firebase.google.com/docs)
- [Firebase CLI](https://firebase.google.com/docs/cli)
- [Cloud Functions for Firebase](https://firebase.google.com/docs/functions)
- [Cloud Firestore](https://firebase.google.com/docs/firestore)
- [Firestore Security Rules](https://firebase.google.com/docs/firestore/security/get-started)
- [Firebase Storage](https://firebase.google.com/docs/storage)
- [Firebase Cloud Messaging Web](https://firebase.google.com/docs/cloud-messaging/js/client)
- [Mercado Pago Developers](https://www.mercadopago.com.br/developers/pt)
- [SuperFrete API](https://superfrete.com/)

## 19. Manutenção deste README

Atualize este arquivo sempre que houver:
- Nova página ou módulo.
- Nova Cloud Function.
- Nova coleção ou mudança de campos Firestore.
- Alteração nas regras de segurança.
- Nova integração externa.
- Mudança no fluxo de pagamento, frete ou pedido.
- Alteração de secrets.
- Mudança nos comandos de instalação, testes ou deploy.
- Conclusão de pendência registrada neste documento.

**Regra de documentação:** descreva o que está implementado e validado. Se algo estiver planejado, em desenvolvimento ou depender de configuração externa, identifique explicitamente esse estado.
