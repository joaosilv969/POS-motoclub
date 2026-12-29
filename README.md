# Bar POS Community | Management Software for Associations, Motorcycle Clubs, Community Groups, and Bars

Web-based management software for associations, motorcycle clubs, community groups, recreational clubs, and community bars. This project works as a bar POS system, stock management system, member management tool, dues tracking platform, and merchandising admin system in a single application.

This project brings together:
- bar and merchandising sales
- tables and open orders
- products, stock, and stock movements
- members and dues payments
- admin and employee user roles
- operational reports

The goal is to stay simple to install, easy to use, and practical for small teams that need reliable software for the day-to-day work of a community space.

## Community Management Software

Bar POS Community was designed for organizations where management happens at the counter, at the tables, during events, in treasury work, and in daily interaction with members and visitors.

It is especially useful for:
- motorcycle clubs
- local associations
- community groups
- recreational clubs
- clubhouse bars
- merchandising stands at events

If someone is looking for association management software, motorcycle club software, a bar POS system, member management software, or a dues tracking platform, this project was built for exactly that kind of real-world use.

## Main Features

### Bar POS and Point of Sale
- fast counter sales
- payment method selection
- change calculation for cash payments
- receipt generation

### Tables
- open a table order
- add and update products
- close a table with payment
- cancel a table when needed

### Stock and Product Management
- manage bar and merchandising products
- categories by area
- product images
- low-stock alerts
- stock movement history

### Member and Dues Management
- member registration
- search by member number and name
- yearly dues payments
- payment history and cancellation

### Administration and Settings
- users and permissions
- brand configuration
- cancellation PIN
- default dues amount
- application language

## Relevant Search Keywords

This repository may be useful for people searching for:
- association management software
- motorcycle club software
- community group software
- bar POS system
- bar management software
- stock management for bars
- member management software
- dues management software
- merchandising management software
- recreational club management app

## Stack

- Node.js
- Express
- EJS
- MariaDB
- Docker Compose

## How to Install the Software

### 1. Clone the project

```bash
git clone <repo> bar-pos-community
cd bar-pos-community
```

### 2. Create the environment file

```bash
cp .env.example .env
```

You can edit `.env` before starting if you want to change ports, credentials, or other runtime settings.

### 3. Start the system with Docker

Recommended option:

```bash
docker compose -f docker-compose.yaml up -d --build --remove-orphans
```

Alternative option:

```bash
docker compose -f docker-compose.yml up -d --build --remove-orphans
```

### 4. Open the application in your browser

- Application: `http://localhost`

### 5. Stop the services

```bash
docker compose -f docker-compose.yaml down
```

## Default Login

For testing and first setup:

- Admin: `admin@bar.local`
- Employee: `funcionario@bar.local`

As passwords são geradas na primeira instalação e aparecem uma só vez no registo: `docker logs bar-app1 | grep "Conta inicial"`. Mude-as depois de entrar.

## Install Docker on Ubuntu

If Docker is not installed yet:

```bash
sudo apt update
sudo apt install -y ca-certificates curl gnupg lsb-release
sudo mkdir -p /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg | sudo gpg --dearmor -o /etc/apt/keyrings/docker.gpg
echo \
  "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/ubuntu \
  $(lsb_release -cs) stable" | sudo tee /etc/apt/sources.list.d/docker.list > /dev/null
sudo apt update
sudo apt install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
```

Verification:

```bash
sudo docker version
sudo docker compose version
```

Optional, to use Docker without `sudo`:

```bash
sudo usermod -aG docker $USER
```

Then log out and log back in so the `docker` group is applied.

## Project Structure

```text
.
├─ src/
│  ├─ server.js
│  ├─ db.js
│  ├─ i18n.js
│  └─ views/
├─ public/
│  ├─ css/
│  └─ js/
├─ scripts/init-db.js
├─ migrations/
├─ docker-compose.yaml
├─ docker-compose.yml
├─ Dockerfile
└─ package.json
```

## Data, Database, and Configuration

The system uses:
- MariaDB for persistent data
- database-backed sessions
- Docker volumes for uploads
- server-side brand configuration

Main variables in `.env`:
- `APP_PUBLIC_PORT`
- `SESSION_SECRET`
- `DB_HOST`
- `DB_PORT`
- `DB_NAME`
- `DB_USER`
- `DB_PASSWORD`
- `UPLOAD_DIR`
- `ADMIN_CANCEL_PIN`

## Useful Commands

View logs:

```bash
docker compose -f docker-compose.yaml logs -f app
```

Stop everything:

```bash
docker compose -f docker-compose.yaml down
```

Remove volumes and start fresh:

```bash
docker compose -f docker-compose.yaml down -v
```

Run tests:

```bash
npm test
```

## Application Security

The project already includes a solid baseline for real-world use:
- hashed passwords
- secure `httpOnly` sessions
- separate permissions for admins and employees
- cancellation PIN protection
- baseline security headers with `helmet`
- image upload validation

## Open Source Project for the Community

This repository was designed to be useful in real operations while still being easy to maintain.

There is still plenty of room for the community to improve:
- documentation
- tests
- translations
- accessibility
- reports
- printer integrations
- UI improvements for events and mobile use

## How to Contribute

You can help in several ways:
- report bugs
- suggest improvements
- improve wording and translations
- review real-life usage flows for bars and associations
- implement new features

When contributing, try to keep the focus on:
- simplicity
- stability
- clarity for non-technical users
- a good experience on touch devices

## Project Summary

Bar POS Community is more than just a POS. It is community management software for bar sales, stock, members, dues, and merchandising, built for small teams that need a practical, simple, and collaborative solution.

## Aniversários no Facebook

Em **Configuração > Facebook** (só administradores) a aplicação publica os parabéns dos sócios na página do clube. A API do Facebook só permite publicar em **páginas**, não em perfis pessoais.

1. Em <https://developers.facebook.com>, crie uma aplicação com uma conta que administre a página.
2. No Graph API Explorer, gere um token de utilizador com `pages_show_list`, `pages_read_engagement` e `pages_manage_posts`.
3. Troque-o por um token de longa duração. Faça-o no servidor, porque o pedido usa o segredo da aplicação:
   `GET https://graph.facebook.com/v27.0/oauth/access_token?grant_type=fb_exchange_token&client_id=APP_ID&client_secret=APP_SECRET&fb_exchange_token=TOKEN`
4. Com esse novo token, peça `GET https://graph.facebook.com/v27.0/me/accounts`. Copie o `id` e o `access_token` da página.
5. Guarde-os em **Ligação à página**, carregue em **Testar ligação** e ative a publicação automática.
6. Na ficha de cada sócio que tenha dado autorização, assinale a opção do Facebook. Vem desligada por defeito.

Funcionamento:

- A verificação corre de 5 em 5 minutos, a partir da hora escolhida (fuso `Europe/Lisbon`, alterável com `APP_TIMEZONE`).
- Cada sócio é publicado no máximo uma vez por ano. Quem nasceu a 29 de fevereiro é publicado a 28 nos anos comuns.
- Se o Facebook recusar, há até 3 tentativas automáticas. Se não houver resposta, fica "Por confirmar" e só se repete manualmente, para evitar duplicados.
- Se a aplicação estiver desligada durante todo o dia, esse aniversário não é publicado mais tarde.

## Avisos de cotas em falta

Em **Cotas**, um administrador pode enviar um email a todos os sócios ativos com a cota do ano em falta. Quem não tem email ou foi avisado nos últimos 7 dias fica de fora. A mensagem edita-se em **Configuração > Email**.

## Cópias de segurança

O serviço `backup1` guarda todos os dias, a partir das 5h, a base de dados (`db-DATA.sql.gz`) e os ficheiros carregados (`uploads-DATA.tar.gz`) em `/home/volumes/backups1`. As cópias com mais de 14 dias são apagadas. Pode alterar com `BACKUP_HOUR` e `BACKUP_KEEP_DAYS` no `.env`.

- Cópia imediata: `docker exec bar-backup1 bash /backup.sh once`
- Estado: `docker ps` mostra `bar-backup1` como `unhealthy` se não houver uma cópia nas últimas 30 horas.
- As cópias têm dados pessoais e credenciais. Estão no mesmo disco da aplicação, por isso copie-as regularmente para outro sítio.

Repor uma cópia **substitui os dados atuais**. Faça primeiro uma cópia imediata e pare a aplicação (`docker stop bar-app1`):

```sh
sudo gunzip -c /home/volumes/backups1/db-DATA.sql.gz | docker exec -i bar-mariadb1 sh -c 'exec mariadb -u"$MARIADB_USER" -p"$MARIADB_PASSWORD" "$MARIADB_DATABASE"'
sudo tar -xzf /home/volumes/backups1/uploads-DATA.tar.gz -C /home/volumes/uploads1
docker start bar-app1
```

## Passeios

Em **Clube > Passeios**, os administradores criam, editam e cancelam passeios. Qualquer utilizador da aplicação pode inscrever sócios ou convidados e marcar pagamentos e presenças. O pendura conta para a lotação. Os pagamentos dos passeios não entram no resumo de caixa.

Os textos editam-se em **Configuração > WhatsApp**.

**Partilhar no WhatsApp** abre o WhatsApp com o anúncio já escrito, para escolher o grupo e enviar. As respostas ficam no WhatsApp e as inscrições são registadas à mão na aplicação.

## Domínio e HTTPS (Nginx Proxy Manager)

O serviço `npm1` recebe os pedidos nas portas 80 e 443. O painel não está exposto na internet: abre-se por um túnel SSH, a partir do seu computador.

```sh
ssh -L 8181:127.0.0.1:81 UTILIZADOR@IP_DO_SERVIDOR
```

Com o túnel aberto, entre em <http://localhost:8181>. A conta inicial está no `.env` (`NPM_ADMIN_EMAIL` e `NPM_ADMIN_PASSWORD`) e só é usada no primeiro arranque.

1. Crie no DNS um registo A do domínio com o IP público do servidor.
2. Em **Hosts > Proxy Hosts**, crie ou edite o domínio: `http`, `app1`, porta `3000`.
3. No separador **SSL**, peça um certificado novo Let's Encrypt e ative **Force SSL**. A renovação é automática.

O acesso é feito só pelo domínio, em HTTPS. A porta 80 redireciona para HTTPS e o acesso direto pelo IP do servidor é recusado. Os certificados e as configurações do painel ficam em `/home/volumes/npm1`, que não entra nas cópias de segurança diárias.
