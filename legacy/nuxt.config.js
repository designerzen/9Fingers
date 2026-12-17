const { resolve } = require("path")

module.exports = {
    /* Headers of the page */
    head: {
        meta: [
            { charset: 'utf-8' },
            { name: 'viewport', content: 'width=device-width, initial-scale=1' }
        ],
        link: [
            { rel: 'stylesheet', href: 'https://fonts.googleapis.com/css?family=Roboto' },
            { rel: 'icon', type: 'image/x-icon', href: '/favicon.ico' }
        ]
    },
    css: [
        // Load a node.js module
        //'hover.css/css/hover-min.css',
        // node.js module but we specify the lang
        //{ src: 'bulma', lang: 'sass' },
        // Css file in the project
        // It is important to give an absolute path
        {
            src:resolve(__dirname, 'assets/global.scss'), lang:'sass'
        }
    ],

    modules: [
        '@nuxtjs/axios',
    ],

    axios: {
        // proxyHeaders: false
    }

}