// Configuração do Firebase do projeto full-house-rpg.
// Essas chaves podem ficar públicas: quem protege os dados são as
// regras do arquivo firestore.rules.
export const firebaseConfig = {
  apiKey: "AIzaSyA-0SgR0eIYNavvTzgVQky8Grbalr7wSCc",
  authDomain: "full-house-rpg.firebaseapp.com",
  projectId: "full-house-rpg",
  storageBucket: "full-house-rpg.firebasestorage.app",
  messagingSenderId: "369540528072",
  appId: "1:369540528072:web:6bf1c72637b168dc1cf2fd"
};

// Transmissão de tela (aba Tabletop). O padrão usa só STUN público do Google,
// que funciona na maioria das redes. Se algum jogador não conseguir assistir
// (rede de celular ou de empresa muito fechada), dá para colocar aqui um
// servidor TURN, por exemplo o gratuito do metered.ca:
// export const iceServers = [
//   { urls: "stun:stun.l.google.com:19302" },
//   { urls: "turn:SEU-SERVIDOR:80", username: "USUARIO", credential: "SENHA" }
// ];
