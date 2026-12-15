package com.dsk.gateway

import android.content.Context

object AppContext {
    lateinit var value: Context
        private set

    fun initialize(context: Context) {
        value = context.applicationContext
    }
}

fun appContext(): Context = AppContext.value
